import "server-only";
import { createHmac, randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { sandboxProviderPayments } from "@/server/db/schema";
import { hmac, randomToken, safeEqual } from "@/server/secret";
import type { CreatePaymentRequest, PaymentProviderAdapter, ProviderPayment, ProviderPaymentStatus, ProviderWebhookEvent, WebhookParse } from "./provider";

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

  async refund(reference: string, amountMinor: number) {
    const db = await getDb();
    const [row] = await db
      .update(sandboxProviderPayments)
      .set({ status: "refunded", refundedMinor: sql`${sandboxProviderPayments.refundedMinor} + ${amountMinor}`, updatedAt: new Date() })
      .where(sql`${sandboxProviderPayments.reference} = ${reference} and ${sandboxProviderPayments.status} = 'succeeded' and ${sandboxProviderPayments.refundedMinor} + ${amountMinor} <= ${sandboxProviderPayments.amountMinor}`)
      .returning();
    return { refundReference: `SBXR_${randomToken(8)}`, status: row ? ("succeeded" as const) : ("failed" as const) };
  }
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
