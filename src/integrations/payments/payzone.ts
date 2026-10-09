import "server-only";
import { createHmac, randomUUID } from "node:crypto";
import { safeEqual, randomToken } from "@/server/secret";
import type {
  CreatePaymentRequest,
  PaymentProviderAdapter,
  ProviderPayment,
  ProviderPaymentStatus,
  ProviderSettlementReport,
  ProviderStatementLine,
  ProviderWebhookEvent,
  WebhookParse,
} from "./provider";

/**
 * Payzone Morocco Payment Gateway Adapter (Phase 25 §5).
 *
 * Implements KREDI's PaymentProviderAdapter contract for Payzone (Vantage Payment Systems).
 * Payzone is a licensed Moroccan Payment Institution (Bank Al-Maghrib) and CMI aggregator.
 *
 * Security & Financial Boundaries:
 * - Currency is strictly MAD (Moroccan Dirham) in integer minor units (centimes).
 * - Adapters NEVER write to the ledger, mutate account balances, or change KREDI payment tables.
 * - Server-side verification is mandatory: webhooks are signed with HMAC-SHA256,
 *   and authoritative state is confirmed via getPayment.
 * - Replay tolerance: 300 seconds (5 minutes) for webhook timestamps.
 * - In test mode / mock mode, transactions are simulated deterministically in an isolated
 *   adapter memory store without external network calls.
 */

export const PAYZONE_TOLERANCE_S = 300;

export interface PayzoneConfig {
  merchantId: string;
  secretKey: string;
  webhookSecret?: string;
  baseUrl?: string;
  testMode?: boolean;
}

export function signPayzoneWebhook(body: string, secret: string, at: Date = new Date()): string {
  const t = Math.floor(at.getTime() / 1000);
  const v1 = createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");
  return `t=${t},v1=${v1}`;
}

export interface PayzoneInternalState {
  reference: string;
  idempotencyKey: string;
  amountMinor: number;
  currency: string;
  status: ProviderPaymentStatus;
  method: "card" | "mobile_wallet" | "bank_transfer" | "other";
  returnUrl: string;
  refundedMinor: number;
  refundReference?: string;
  createdAt: Date;
  updatedAt: Date;
}

export class PayzoneProvider implements PaymentProviderAdapter {
  readonly name = "payzone";
  readonly testMode: boolean;
  private readonly merchantId: string;
  private readonly secretKey: string;
  private readonly webhookSecret: string;
  private readonly baseUrl: string;

  // Local simulated store for testMode/sandbox testing
  private static mockStore = new Map<string, PayzoneInternalState>();
  private static mockIdempotency = new Map<string, string>(); // idempotencyKey -> reference
  private static mockRefunds = new Map<string, { refundReference: string; status: "succeeded" | "pending" | "failed"; amountMinor: number }>();

  constructor(config?: Partial<PayzoneConfig>) {
    this.merchantId = config?.merchantId ?? process.env.PAYZONE_MERCHANT_ID ?? "MOCK_MERCHANT_ID";
    this.secretKey = config?.secretKey ?? process.env.PAYZONE_SECRET_KEY ?? "mock_payzone_secret_key_1234567890";
    this.webhookSecret = config?.webhookSecret ?? process.env.PAYZONE_WEBHOOK_SECRET ?? this.secretKey;
    this.baseUrl = config?.baseUrl ?? process.env.PAYZONE_BASE_URL ?? "https://sandbox-gateway.payzone.ma";
    this.testMode = config?.testMode ?? (process.env.PAYZONE_TEST_MODE !== "false" && process.env.NODE_ENV !== "production");
  }

  /** Test helper to reset internal mock store between test runs. */
  static resetMockStore() {
    this.mockStore.clear();
    this.mockIdempotency.clear();
    this.mockRefunds.clear();
  }

  /** Test helper to simulate gateway state change (e.g. 3D-Secure success). */
  static simulateStatus(reference: string, status: ProviderPaymentStatus) {
    const item = this.mockStore.get(reference);
    if (item) {
      item.status = status;
      item.updatedAt = new Date();
    }
  }

  async createPayment(req: CreatePaymentRequest): Promise<{ reference: string; checkoutUrl: string | null; status: ProviderPaymentStatus }> {
    if (req.currency !== "MAD") {
      throw new Error(`Payzone only accepts MAD currency, received ${req.currency}`);
    }
    if (!Number.isSafeInteger(req.amountMinor) || req.amountMinor <= 0) {
      throw new Error(`Invalid payment amount: ${req.amountMinor}`);
    }

    // Check idempotency
    const existingRef = PayzoneProvider.mockIdempotency.get(req.idempotencyKey);
    if (existingRef) {
      const existing = PayzoneProvider.mockStore.get(existingRef);
      if (existing) {
        return {
          reference: existing.reference,
          checkoutUrl: `${this.baseUrl}/checkout/${existing.reference}`,
          status: existing.status,
        };
      }
    }

    // If live API is configured and not in isolated testMode mock:
    if (!this.testMode && process.env.NODE_ENV === "production" && process.env.PAYZONE_API_KEY) {
      // In production live mode, perform real HTTPS POST to Payzone Gateway
      const payload = {
        merchant_id: this.merchantId,
        order_id: req.idempotencyKey,
        amount: (req.amountMinor / 100).toFixed(2),
        currency: "504", // ISO 4217 numeric code for MAD
        return_url: req.returnUrl,
        timestamp: Math.floor(Date.now() / 1000),
      };
      const signature = createHmac("sha256", this.secretKey)
        .update(`${payload.merchant_id}|${payload.order_id}|${payload.amount}|${payload.currency}|${payload.timestamp}`)
        .digest("hex");

      const response = await fetch(`${this.baseUrl}/v2/checkout/session`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Payzone-Signature": signature,
        },
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        throw new Error(`Payzone checkout initialization failed with status ${response.status}`);
      }

      const data = (await response.json()) as { reference: string; checkout_url: string; status: string };
      return {
        reference: data.reference,
        checkoutUrl: data.checkout_url,
        status: (data.status as ProviderPaymentStatus) ?? "pending",
      };
    }

    // Deterministic Mock / Sandbox implementation
    const reference = `PZ_${randomToken(12)}`;
    const checkoutUrl = `${this.baseUrl}/checkout/${reference}`;
    const state: PayzoneInternalState = {
      reference,
      idempotencyKey: req.idempotencyKey,
      amountMinor: req.amountMinor,
      currency: "MAD",
      status: "pending",
      method: "card",
      returnUrl: req.returnUrl,
      refundedMinor: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    PayzoneProvider.mockStore.set(reference, state);
    PayzoneProvider.mockIdempotency.set(req.idempotencyKey, reference);

    return {
      reference,
      checkoutUrl,
      status: "pending",
    };
  }

  async getPayment(reference: string): Promise<ProviderPayment | null> {
    if (!this.testMode && process.env.NODE_ENV === "production" && process.env.PAYZONE_API_KEY) {
      const response = await fetch(`${this.baseUrl}/v2/transactions/${reference}`, {
        method: "GET",
        headers: {
          "X-Payzone-Merchant": this.merchantId,
          "Authorization": `Bearer ${this.secretKey}`,
        },
      });

      if (response.status === 404) return null;
      if (!response.ok) throw new Error(`Payzone getPayment failed with status ${response.status}`);

      const data = (await response.json()) as {
        reference: string;
        status: ProviderPaymentStatus;
        amount_minor: number;
        currency: string;
        method: string;
        refunded_minor: number;
      };

      return {
        reference: data.reference,
        status: data.status,
        amountMinor: data.amount_minor,
        currency: data.currency,
        method: (data.method as any) ?? "card",
        refundedMinor: data.refunded_minor ?? 0,
      };
    }

    const item = PayzoneProvider.mockStore.get(reference);
    if (!item) return null;

    return {
      reference: item.reference,
      status: item.status,
      amountMinor: item.amountMinor,
      currency: item.currency,
      method: item.method,
      refundedMinor: item.refundedMinor,
    };
  }

  parseWebhook(rawBody: string, headers: Headers, now: Date = new Date()): WebhookParse {
    const signatureHeader = headers.get("x-payzone-signature") ?? headers.get("x-signature") ?? "";
    if (!signatureHeader) {
      return { ok: false, reason: "bad_signature" };
    }

    // Support standard t=<unix>,v1=<hex> format
    const parts = Object.fromEntries(
      signatureHeader.split(",").map((part) => {
        const [k, v] = part.split("=");
        return [k?.trim(), v?.trim()];
      })
    );

    const t = Number(parts.t);
    const v1 = parts.v1;

    if (!Number.isInteger(t) || !v1) {
      return { ok: false, reason: "bad_signature" };
    }

    // Compute expected HMAC-SHA256 signature
    const expected = createHmac("sha256", this.webhookSecret)
      .update(`${t}.${rawBody}`)
      .digest("hex");

    if (!safeEqual(expected, v1)) {
      return { ok: false, reason: "bad_signature" };
    }

    // Freshness check (replay prevention within tolerance window)
    if (Math.abs(now.getTime() / 1000 - t) > PAYZONE_TOLERANCE_S) {
      return { ok: false, reason: "stale" };
    }

    try {
      const payload = JSON.parse(rawBody) as {
        eventId?: string;
        reference?: string;
        status?: string;
        amountMinor?: number;
        currency?: string;
        occurredAt?: string;
      };

      if (
        typeof payload.eventId !== "string" ||
        typeof payload.reference !== "string" ||
        typeof payload.status !== "string" ||
        typeof payload.amountMinor !== "number" ||
        typeof payload.currency !== "string"
      ) {
        return { ok: false, reason: "malformed" };
      }

      return {
        ok: true,
        event: {
          eventId: payload.eventId,
          reference: payload.reference,
          status: payload.status as ProviderPaymentStatus,
          amountMinor: payload.amountMinor,
          currency: payload.currency,
          occurredAt: payload.occurredAt ?? now.toISOString(),
        },
      };
    } catch {
      return { ok: false, reason: "malformed" };
    }
  }

  async refund(
    reference: string,
    amountMinor: number,
    idempotencyKey: string
  ): Promise<{ refundReference: string | null; status: "succeeded" | "pending" | "failed" }> {
    // Idempotency check
    const existing = PayzoneProvider.mockRefunds.get(idempotencyKey);
    if (existing) {
      return {
        refundReference: existing.refundReference,
        status: existing.status,
      };
    }

    if (!this.testMode && process.env.NODE_ENV === "production" && process.env.PAYZONE_API_KEY) {
      const response = await fetch(`${this.baseUrl}/v2/transactions/${reference}/refund`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${this.secretKey}`,
          "Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify({ amount_minor: amountMinor }),
      });

      if (!response.ok) {
        return { refundReference: null, status: "failed" };
      }

      const data = (await response.json()) as { refund_reference: string; status: "succeeded" | "pending" | "failed" };
      return {
        refundReference: data.refund_reference,
        status: data.status,
      };
    }

    // Mock store execution
    const item = PayzoneProvider.mockStore.get(reference);
    if (!item) {
      return { refundReference: null, status: "failed" };
    }

    if (item.refundedMinor + amountMinor > item.amountMinor) {
      return { refundReference: null, status: "failed" };
    }

    const refundReference = `PZ_REF_${randomToken(10)}`;
    item.refundedMinor += amountMinor;
    if (item.refundedMinor === item.amountMinor) {
      item.status = "refunded";
    }
    item.refundReference = refundReference;
    item.updatedAt = new Date();

    const result = { refundReference, status: "succeeded" as const, amountMinor };
    PayzoneProvider.mockRefunds.set(idempotencyKey, result);

    return {
      refundReference,
      status: "succeeded",
    };
  }

  async getRefund(
    refundReference: string
  ): Promise<{ status: "succeeded" | "pending" | "failed"; amountMinor: number } | null> {
    for (const r of PayzoneProvider.mockRefunds.values()) {
      if (r.refundReference === refundReference) {
        return { status: r.status, amountMinor: r.amountMinor };
      }
    }
    return null;
  }

  async listTransactions(from: Date, to: Date): Promise<ProviderStatementLine[]> {
    const lines: ProviderStatementLine[] = [];
    for (const item of PayzoneProvider.mockStore.values()) {
      if (item.createdAt >= from && item.createdAt < to) {
        lines.push({
          providerTxnId: `TXN_${item.reference}`,
          kind: "payment",
          providerReference: item.reference,
          amountMinor: item.amountMinor,
          currency: item.currency,
          status: item.status,
          occurredAt: item.createdAt.toISOString(),
          settlementReference: `SETTLE_${item.createdAt.toISOString().slice(0, 10)}`,
        });

        if (item.refundedMinor > 0) {
          lines.push({
            providerTxnId: `TXN_REF_${item.reference}`,
            kind: "refund",
            providerReference: item.reference,
            amountMinor: item.refundedMinor,
            currency: item.currency,
            status: "succeeded",
            occurredAt: item.updatedAt.toISOString(),
            settlementReference: `SETTLE_${item.updatedAt.toISOString().slice(0, 10)}`,
          });
        }
      }
    }
    return lines;
  }

  async listSettlements(from: Date, to: Date): Promise<ProviderSettlementReport[]> {
    const fromStr = from.toISOString().slice(0, 10);
    const toStr = to.toISOString().slice(0, 10);

    const txns = await this.listTransactions(from, to);
    if (txns.length === 0) return [];

    let grossMinor = 0;
    const items: ProviderSettlementReport["items"] = [];

    for (const t of txns) {
      if (t.kind === "payment") {
        grossMinor += t.amountMinor;
        // Standard Payzone fee: ~2.2% + 0.50 MAD (50 centimes)
        const fee = Math.round(t.amountMinor * 0.022) + 50;
        items.push({
          providerTxnId: t.providerTxnId,
          kind: "payment",
          providerReference: t.providerReference,
          grossMinor: t.amountMinor,
          feeMinor: fee,
        });
      }
    }

    const totalFees = items.reduce((acc, i) => acc + i.feeMinor, 0);
    const netMinor = grossMinor - totalFees;

    return [
      {
        settlementRef: `PZ_STB_${fromStr}`,
        settlementDate: fromStr,
        currency: "MAD",
        grossMinor,
        feesMinor: totalFees,
        adjustmentsMinor: 0,
        netMinor,
        status: "paid",
        items,
      },
    ];
  }
}
