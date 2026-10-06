import { eq, sql } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import { paymentAttempts, payments } from "@/server/db/schema";
import { POST as webhookRoute } from "@/app/api/webhooks/payments/[provider]/route";
import { sandboxComplete } from "@/integrations/payments/sandbox";
import { initiatePayment } from "@/server/domain/payments";
import { postCredit } from "@/server/domain/ledger";
import { createFeeSchedule } from "@/server/finance/fees";
import { actorFor, customerIn, merchantWithShop, nextPhone, op } from "../helpers";

/** Phase 17 fixtures: a shop, a customer owing money, a sandbox payment taken to "succeeded" through the real webhook path. */
export async function shopWithDebt(db: Db, name = "Hanout Finance", debtMinor = 100_000) {
  const shop = await merchantWithShop(db, name, null);
  const phone = nextPhone();
  const account = await customerIn(db, shop.ctx, { phone });
  await postCredit(db, shop.ctx, account.id, { amountMinor: debtMinor, operationId: op(), overrideLimit: false, notify: false });
  const customer = await actorFor(db, phone);
  return { shop, account, customer };
}

export async function deliver(body: string, signature: string) {
  const req = new Request("https://kredi.test/api/webhooks/payments/sandbox", { method: "POST", body, headers: { "x-sandbox-signature": signature } });
  const res = await webhookRoute(req, { params: Promise.resolve({ provider: "sandbox" }) });
  return { status: res.status, json: (await res.json()) as { outcome: string } };
}

/** Customer pays `amountMinor` online; the sandbox confirms; the signed webhook is delivered. */
export async function paidOnline(db: Db, w: Awaited<ReturnType<typeof shopWithDebt>>, amountMinor: number, outcome: "succeeded" | "failed" = "succeeded") {
  const view = await initiatePayment(db, w.customer, { accountId: w.account.id, amountMinor, idempotencyKey: op() });
  const [attempt] = await db.select().from(paymentAttempts).where(eq(paymentAttempts.paymentId, view.id));
  const done = (await sandboxComplete(attempt!.providerReference!, outcome))!;
  const delivery = await deliver(done.body, done.signature);
  const [p] = await db.select().from(payments).where(eq(payments.id, view.id));
  return { payment: p!, done, delivery };
}

/** The provider's own processing fee as KREDI expects it (matches the sandbox default 2.5% + 1 MAD). */
export async function sandboxFeeSchedule(db: Db, bps = 250, fixedMinor = 100) {
  return createFeeSchedule(db, null, { feeType: "payment_processing", provider: "sandbox", method: "bps_plus_fixed", bps, fixedMinor, effectiveFrom: new Date("2020-01-01T00:00:00Z") }, { allowPastStart: true });
}

/** Moves a verified payment's KREDI confirmation time (fixture; not a financial field). */
export async function confirmedAt(db: Db, paymentId: string, at: Date) {
  await db.execute(sql`update payments set succeeded_at = ${at.toISOString()}::timestamptz, created_at = ${at.toISOString()}::timestamptz where id = ${paymentId}`);
}

export const utcDay = (offsetDays = 0, now = new Date()) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) + offsetDays * 86_400_000);
