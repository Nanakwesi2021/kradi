import "server-only";
import { createHmac, randomUUID } from "node:crypto";
import { and, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { sandboxProviderPayments } from "@/server/db/schema";
import { hmac, randomToken, safeEqual } from "@/server/secret";
import type { CreatePaymentRequest, PaymentProviderAdapter, ProviderPayment, ProviderPaymentStatus, ProviderSettlementReport, ProviderStatementLine, ProviderWebhookEvent, WebhookParse } from "./provider";

/**
 * KREDI SANDBOX payment provider — DEVELOPMENT AND TESTS ONLY.
 *
 * Stands in for a real provider so the whole lifecycle (checkout, signed
 * webhook, verification by status lookup, refund, reconciliation) can be
 * exercised end to end. It is not a payment provider: no money ever moves,
 * the UI shows "TEST MODE", and getPaymentProvider() refuses it when
 * NODE_ENV=production. Its state lives in its own table, read only through
 * this adapter, the way a real provider's state lives in its own system.
 *
 * Webhook signature (modelled on common provider schemes):
 *   X-Sandbox-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>
 * Rejected when the signature is wrong or older than 5 minutes (replay).
 */
export const SANDBOX_TOLERANCE_S = 300;

function webhookSecret(): string {
  return process.env.PAYMENT_SANDBOX_WEBHOOK_SECRET ?? hmac("sandbox-webhook-secret");
}

export function signSandboxWebhook(body: string, at: Date = new Date()): string {
  const t = Math.floor(at.getTime() / 1000);
  const v1 = createHmac("sha256", webhookSecret()).update(`${t}.${body}`).digest("hex");
  return `t=${t},v1=${v1}`;
}

function toProvider(r: typeof sandboxProviderPayments.$inferSelect): ProviderPayment {
  return {
    reference: r.reference,
    status: r.status as ProviderPaymentStatus,
    amountMinor: r.amountMinor,
    currency: r.currency,
    method: "card",
    refundedMinor: r.refundedMinor,
  };
}

export class SandboxProvider implements PaymentProviderAdapter {
  readonly name = "sandbox";
  readonly testMode = true;

  async createPayment(req: CreatePaymentRequest) {
    const db = await getDb();
    const [existing] = await db.select().from(sandboxProviderPayments).where(eq(sandboxProviderPayments.idempotencyKey, req.idempotencyKey)).limit(1);
    const row =
      existing ??
      (
        await db
          .insert(sandboxProviderPayments)
          .values({
            reference: `SBX_${randomToken(12)}`,
            idempotencyKey: req.idempotencyKey,
            amountMinor: req.amountMinor,
            currency: req.currency,
            returnUrl: req.returnUrl,
          })
          .returning()
      )[0]!;
    return { reference: row.reference, checkoutUrl: `/dev/pay/${row.reference}`, status: row.status as ProviderPaymentStatus };
  }

  async getPayment(reference: string) {
    const db = await getDb();
    const [row] = await db.select().from(sandboxProviderPayments).where(eq(sandboxProviderPayments.reference, reference)).limit(1);
    return row ? toProvider(row) : null;
  }

  parseWebhook(rawBody: string, headers: Headers, now: Date = new Date()): WebhookParse {
    const header = headers.get("x-sandbox-signature") ?? "";
    const parts = Object.fromEntries(header.split(",").map((kv) => kv.split("=") as [string, string]));
    const t = Number(parts.t);
    if (!Number.isInteger(t) || typeof parts.v1 !== "string") return { ok: false, reason: "bad_signature" };
    const want = createHmac("sha256", webhookSecret()).update(`${t}.${rawBody}`).digest("hex");
    if (!safeEqual(want, parts.v1)) return { ok: false, reason: "bad_signature" };
    if (Math.abs(now.getTime() / 1000 - t) > SANDBOX_TOLERANCE_S) return { ok: false, reason: "stale" };
    try {
      const e = JSON.parse(rawBody) as Partial<ProviderWebhookEvent>;
      if (typeof e.eventId !== "string" || typeof e.reference !== "string" || typeof e.status !== "string" || typeof e.amountMinor !== "number" || typeof e.currency !== "string") {
        return { ok: false, reason: "malformed" };
      }
      return { ok: true, event: { eventId: e.eventId, reference: e.reference, status: e.status as ProviderPaymentStatus, amountMinor: e.amountMinor, currency: e.currency, occurredAt: String(e.occurredAt ?? now.toISOString()) } };
    } catch {
      return { ok: false, reason: "malformed" };
    }
  }

  /** Idempotent by key, like a real provider: the same key returns the same refund. */
  async refund(reference: string, amountMinor: number, idempotencyKey: string) {
    const db = await getDb();
    const [prior] = await db.select().from(sandboxProviderPayments).where(eq(sandboxProviderPayments.refundIdempotencyKey, idempotencyKey)).limit(1);
    if (prior) return { refundReference: prior.refundReference, status: "succeeded" as const };
    if (sandboxState.refundMode === "pending") return { refundReference: null, status: "pending" as const };
    if (sandboxState.refundMode === "fail") return { refundReference: null, status: "failed" as const };
    const [row] = await db
      .update(sandboxProviderPayments)
      .set({ status: "refunded", refundedMinor: sql`${sandboxProviderPayments.refundedMinor} + ${amountMinor}`, refundIdempotencyKey: idempotencyKey, refundReference: `SBXR_${randomToken(8)}`, refundedAt: new Date(), updatedAt: new Date() })
      .where(sql`${sandboxProviderPayments.reference} = ${reference} and ${sandboxProviderPayments.status} = 'succeeded' and ${sandboxProviderPayments.refundedMinor} + ${amountMinor} <= ${sandboxProviderPayments.amountMinor}`)
      .returning();
    return { refundReference: row?.refundReference ?? null, status: row ? ("succeeded" as const) : ("failed" as const) };
  }

  async getRefund(refundReference: string) {
    const db = await getDb();
    const [row] = await db.select().from(sandboxProviderPayments).where(eq(sandboxProviderPayments.refundReference, refundReference)).limit(1);
    return row ? { status: "succeeded" as const, amountMinor: row.refundedMinor } : null;
  }

  /** Captures (at creation time) and refunds (at refund time) that occurred in [from, to). */
  async listTransactions(from: Date, to: Date): Promise<ProviderStatementLine[]> {
    const db = await getDb();
    const rows = await db.select().from(sandboxProviderPayments).where(inArray(sandboxProviderPayments.status, ["succeeded", "refunded"]));
    const lines: ProviderStatementLine[] = [];
    for (const r of rows) {
      if (r.createdAt >= from && r.createdAt < to) {
        lines.push({ providerTxnId: `${r.reference}:capture`, kind: "payment", providerReference: r.reference, amountMinor: r.amountMinor, currency: r.currency, status: "succeeded", occurredAt: r.createdAt.toISOString(), settlementReference: settlementRef(r.createdAt) });
      }
      if (r.refundReference && r.refundedAt && r.refundedAt >= from && r.refundedAt < to) {
        lines.push({ providerTxnId: r.refundReference, kind: "refund", providerReference: r.reference, amountMinor: r.refundedMinor, currency: r.currency, status: "succeeded", occurredAt: r.refundedAt.toISOString(), settlementReference: settlementRef(r.refundedAt) });
      }
    }
    return [...lines, ...sandboxState.extraLines.filter((l) => new Date(l.occurredAt) >= from && new Date(l.occurredAt) < to)];
  }

  /** One settlement per UTC day of activity, paid the next day: captures − refunds, sandbox fee per capture. */
  async listSettlements(from: Date, to: Date): Promise<ProviderSettlementReport[]> {
    const lines = await this.listTransactions(new Date(from.getTime() - 86_400_000), to);
    const byRef = new Map<string, ProviderStatementLine[]>();
    for (const l of lines) if (l.settlementReference) (byRef.get(l.settlementReference) ?? byRef.set(l.settlementReference, []).get(l.settlementReference)!).push(l);
    const out: ProviderSettlementReport[] = [];
    for (const [ref, ls] of byRef) {
      const day = ref.slice(5);
      const settlementDate = new Date(Date.parse(`${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6, 8)}T00:00:00Z`) + 86_400_000);
      if (settlementDate < from || settlementDate >= to) continue;
      const items = ls
        .filter((l) => l.kind === "payment" || l.kind === "refund")
        .map((l) => ({ providerTxnId: l.providerTxnId, kind: l.kind as "payment" | "refund", providerReference: l.providerReference, grossMinor: l.kind === "payment" ? l.amountMinor : -l.amountMinor, feeMinor: l.kind === "payment" ? sandboxFee(l.amountMinor) : 0 }));
      const grossMinor = items.reduce((a, i) => a + i.grossMinor, 0);
      const feesMinor = items.reduce((a, i) => a + i.feeMinor, 0);
      const adjustmentsMinor = sandboxState.adjustments.get(ref) ?? 0;
      out.push({ settlementRef: ref, settlementDate: settlementDate.toISOString().slice(0, 10), currency: "MAD", grossMinor, feesMinor, adjustmentsMinor, netMinor: grossMinor - feesMinor + adjustmentsMinor + (sandboxState.netSkew.get(ref) ?? 0), status: "paid", items });
    }
    return out;
  }
}

const settlementRef = (d: Date) => `SBXS_${d.toISOString().slice(0, 10).replaceAll("-", "")}`;

/** The sandbox "provider's" own pricing: SANDBOX_FEE_BPS (default 250 = 2.5%) + SANDBOX_FEE_FIXED_MINOR (default 100 = 1 MAD), half-up. */
export function sandboxFee(amountMinor: number): number {
  const bps = sandboxState.feeBps ?? Number(process.env.SANDBOX_FEE_BPS ?? 250);
  const fixed = Number(process.env.SANDBOX_FEE_FIXED_MINOR ?? 100);
  return Number((BigInt(amountMinor) * BigInt(bps) * 2n + 10_000n) / 20_000n) + fixed;
}

/**
 * Test hooks (sandbox only): make the "provider" disagree with KREDI the way
 * real providers sometimes do, so reconciliation can be exercised.
 */
export const sandboxState = {
  refundMode: "succeed" as "succeed" | "pending" | "fail",
  feeBps: undefined as number | undefined,
  extraLines: [] as ProviderStatementLine[],
  adjustments: new Map<string, number>(),
  netSkew: new Map<string, number>(),
  reset() {
    this.refundMode = "succeed";
    this.feeBps = undefined;
    this.extraLines = [];
    this.adjustments.clear();
    this.netSkew.clear();
  },
};

/** Test helper: a capture the provider knows about and KREDI does not. */
export async function sandboxForeignCapture(amountMinor: number, at = new Date()) {
  const db = await getDb();
  const [row] = await db
    .insert(sandboxProviderPayments)
    .values({ reference: `SBX_${randomToken(12)}`, idempotencyKey: `foreign:${randomUUID()}`, amountMinor, currency: "MAD", status: "succeeded", returnUrl: "/", createdAt: at, updatedAt: at })
    .returning();
  return row!;
}

/** Test helper: move a sandbox record in time (provider-side clock), e.g. to put a capture in yesterday's settlement. */
export async function sandboxBackdate(reference: string, at: Date) {
  const db = await getDb();
  await db.update(sandboxProviderPayments).set({ createdAt: at }).where(and(eq(sandboxProviderPayments.reference, reference), gte(sandboxProviderPayments.amountMinor, 0), lt(sandboxProviderPayments.createdAt, new Date(Date.now() + 86_400_000))));
}

/**
 * Sandbox only: the "customer" completes or abandons the checkout. Updates
 * the sandbox's own state and returns the signed webhook a provider would
 * send. Callers deliver it to /api/webhooks/payments/sandbox.
 */
export async function sandboxComplete(reference: string, outcome: "succeeded" | "failed" | "cancelled", opts: { amountMinor?: number; currency?: string } = {}) {
  const db = await getDb();
  const [row] = await db
    .update(sandboxProviderPayments)
    .set({ status: outcome, updatedAt: new Date(), ...(opts.amountMinor !== undefined ? { amountMinor: opts.amountMinor } : {}), ...(opts.currency ? { currency: opts.currency } : {}) })
    .where(sql`${sandboxProviderPayments.reference} = ${reference} and ${sandboxProviderPayments.status} = 'pending'`)
    .returning();
  const current = row ?? (await db.select().from(sandboxProviderPayments).where(eq(sandboxProviderPayments.reference, reference)).limit(1))[0];
  if (!current) return null;
  const event: ProviderWebhookEvent = {
    eventId: `evt_${randomUUID()}`,
    reference: current.reference,
    status: current.status as ProviderPaymentStatus,
    amountMinor: current.amountMinor,
    currency: current.currency,
    occurredAt: new Date().toISOString(),
  };
  const body = JSON.stringify(event);
  return { event, body, signature: signSandboxWebhook(body), returnUrl: current.returnUrl };
}
