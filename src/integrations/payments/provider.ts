import "server-only";
import { SandboxProvider } from "./sandbox";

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

export interface PaymentProviderAdapter {
  readonly name: string;
  /** True for sandbox/test environments: the UI says "TEST MODE". */
  readonly testMode: boolean;
  createPayment(req: CreatePaymentRequest): Promise<{ reference: string; checkoutUrl: string | null; status: ProviderPaymentStatus }>;
  getPayment(reference: string): Promise<ProviderPayment | null>;
  parseWebhook(rawBody: string, headers: Headers, now?: Date): WebhookParse;
  /** Absent when the provider has no refund API. */
  refund?(reference: string, amountMinor: number, idempotencyKey: string): Promise<{ refundReference: string; status: "succeeded" | "pending" | "failed" }>;
}

let override: PaymentProviderAdapter | null | undefined;
export function setPaymentProviderForTests(p: PaymentProviderAdapter | null | undefined) {
  override = p;
}

/** The configured provider, or null (NOT CONFIGURED: the UI offers in-shop payment only). */
export function getPaymentProvider(): PaymentProviderAdapter | null {
  if (override !== undefined) return override;
  const kind = process.env.PAYMENT_PROVIDER ?? "none";
  if (kind === "sandbox" && process.env.NODE_ENV !== "production") return new SandboxProvider();
  return null;
}

export function providerByName(name: string): PaymentProviderAdapter | null {
  const p = getPaymentProvider();
  return p && p.name === name ? p : null;
}
