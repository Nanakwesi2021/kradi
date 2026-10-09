import "server-only";
import { SandboxProvider } from "./sandbox";
import { PayzoneProvider } from "./payzone";
import { resetBreakers, withBreaker } from "@/server/resilience/breaker";
import { withTimeout } from "@/server/resilience/timeout";

/**
 * Payment provider boundary (Phase 5 §10–13).
 *
 *   KREDI ──▶ payment service (src/server/domain/payments.ts) ──▶ adapter ──▶ provider
 *
 * Adapters only talk to the provider. They never touch the ledger, balances
 * or KREDI payment rows: the payment service decides what a verified provider
 * state means for KREDI. Contract for every adapter:
 * - createPayment never means "paid"; it returns a provider reference and,
 *   usually, a checkout URL;
 * - getPayment is the authoritative read used to verify webhooks and to
 *   recover from missed or delayed webhooks;
 * - parseWebhook verifies the provider signature (and freshness) before
 *   returning anything; an unsigned or stale body is rejected;
 * - amounts are integer minor units, currency is returned as the provider
 *   reports it (KREDI checks it, never converts it).
 *
 * Real Moroccan providers (CMI, Payzone, YouCan Pay…) are NOT CONFIGURED: no
 * merchant contract or credentials exist, and their exact webhook signature
 * schemes are not all verifiable from public documentation
 * (docs/payment-providers.md). The only adapter is the local sandbox, which
 * is refused in production.
 */
export type ProviderPaymentStatus = "pending" | "processing" | "succeeded" | "failed" | "cancelled" | "refunded";
export type ProviderMethod = "card" | "mobile_wallet" | "bank_transfer" | "other";

export interface ProviderPayment {
  reference: string;
  status: ProviderPaymentStatus;
  amountMinor: number;
  currency: string;
  method: ProviderMethod;
  refundedMinor: number;
}

export interface ProviderWebhookEvent {
  eventId: string;
  reference: string;
  status: ProviderPaymentStatus;
  amountMinor: number;
  currency: string;
  occurredAt: string;
}

export type WebhookParse = { ok: true; event: ProviderWebhookEvent } | { ok: false; reason: "bad_signature" | "stale" | "malformed" };

export interface CreatePaymentRequest {
  /** Stable per attempt: a retried create call returns the same provider session. */
  idempotencyKey: string;
  amountMinor: number;
  currency: "MAD";
  description: string;
  returnUrl: string;
  expiresAt: Date;
}

/** One line of the provider's statement (Phase 17 §13–§14): what the provider says happened. */
export interface ProviderStatementLine {
  providerTxnId: string;
  kind: "payment" | "refund" | "fee" | "adjustment" | "chargeback";
  /** The payment's provider reference this line belongs to. */
  providerReference: string | null;
  amountMinor: number;
  currency: string;
  status: string;
  occurredAt: string;
  settlementReference: string | null;
}

/** A provider settlement (payout) report: gross − fees + adjustments = net. */
export interface ProviderSettlementReport {
  settlementRef: string;
  settlementDate: string; // YYYY-MM-DD
  currency: string;
  grossMinor: number;
  feesMinor: number;
  adjustmentsMinor: number;
  netMinor: number;
  status: "pending" | "paid" | "failed";
  items: { providerTxnId: string; kind: "payment" | "refund"; providerReference: string | null; grossMinor: number; feeMinor: number }[];
}

/**
 * Contract (Phase 17 §13). Mapping to the spec's operation names:
 * createPayment; getPayment (= verifyPayment: the authoritative read);
 * refund (= refundPayment, idempotent by key); getRefund; parseWebhook
 * (= verifyWebhook + normalizeWebhook: verified signature and freshness,
 * normalized event); listTransactions + listSettlements (= reconcileTransactions
 * input). The core never sees provider-specific formats.
 */
export interface PaymentProviderAdapter {
  readonly name: string;
  /** True for sandbox/test environments: the UI says "TEST MODE". */
  readonly testMode: boolean;
  createPayment(req: CreatePaymentRequest): Promise<{ reference: string; checkoutUrl: string | null; status: ProviderPaymentStatus }>;
  getPayment(reference: string): Promise<ProviderPayment | null>;
  parseWebhook(rawBody: string, headers: Headers, now?: Date): WebhookParse;
  /** Absent when the provider has no refund API. Same idempotency key → same refund, never a second one. */
  refund?(reference: string, amountMinor: number, idempotencyKey: string): Promise<{ refundReference: string | null; status: "succeeded" | "pending" | "failed" }>;
  getRefund?(refundReference: string): Promise<{ status: "succeeded" | "pending" | "failed"; amountMinor: number } | null>;
  /** Statement lines that occurred in [from, to). Absent: reconciliation against the provider is NOT CONFIGURED. */
  listTransactions?(from: Date, to: Date): Promise<ProviderStatementLine[]>;
  /** Settlement reports dated in [from, to). Absent: settlement import NOT CONFIGURED. */
  listSettlements?(from: Date, to: Date): Promise<ProviderSettlementReport[]>;
}

let override: PaymentProviderAdapter | null | undefined;
export function setPaymentProviderForTests(p: PaymentProviderAdapter | null | undefined) {
  override = p;
  resetBreakers();
}

/**
 * Network calls to the provider get a circuit breaker and a hard timeout
 * (Phase 16 §23–24, §34). An open circuit or a timeout is an ERROR to the
 * payment service, never a status: the payment stays pending/processing and
 * is resolved later by getPayment or a verified webhook. parseWebhook is
 * local signature verification and is not wrapped.
 */
const timeoutMs = () => Number(process.env.KREDI_PROVIDER_TIMEOUT_MS ?? 15_000);
export function resilient(p: PaymentProviderAdapter): PaymentProviderAdapter {
  const guard = <T,>(op: string, fn: () => Promise<T>) => withBreaker(`payments:${p.name}`, () => withTimeout(fn(), timeoutMs(), `payment_${op}_timeout`));
  return {
    name: p.name,
    testMode: p.testMode,
    createPayment: (req) => guard("create", () => p.createPayment(req)),
    getPayment: (ref) => guard("get", () => p.getPayment(ref)),
    parseWebhook: (raw, headers, now) => p.parseWebhook(raw, headers, now),
    ...(p.refund ? { refund: (ref: string, amount: number, key: string) => guard("refund", () => p.refund!(ref, amount, key)) } : {}),
    ...(p.getRefund ? { getRefund: (ref: string) => guard("get_refund", () => p.getRefund!(ref)) } : {}),
    ...(p.listTransactions ? { listTransactions: (from: Date, to: Date) => guard("list_transactions", () => p.listTransactions!(from, to)) } : {}),
    ...(p.listSettlements ? { listSettlements: (from: Date, to: Date) => guard("list_settlements", () => p.listSettlements!(from, to)) } : {}),
  };
}

/** The configured provider, or null (NOT CONFIGURED: the UI offers in-shop payment only). */
export function getPaymentProvider(): PaymentProviderAdapter | null {
  if (override !== undefined) return override ? resilient(override) : null;
  const kind = process.env.PAYMENT_PROVIDER ?? "none";
  if (kind === "payzone") return resilient(new PayzoneProvider());
  if (kind === "sandbox" && process.env.NODE_ENV !== "production") return resilient(new SandboxProvider());
  return null;
}

export function providerByName(name: string): PaymentProviderAdapter | null {
  const p = getPaymentProvider();
  if (p && p.name === name) return p;
  if (name === "payzone") return resilient(new PayzoneProvider());
  if (name === "sandbox" && process.env.NODE_ENV !== "production") return resilient(new SandboxProvider());
  return null;
}
