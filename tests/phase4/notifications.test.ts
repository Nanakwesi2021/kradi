import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { Db, Executor } from "@/server/db/client";
import { customerAccounts, customers, domainEvents, notifications } from "@/server/db/schema";
import { POST as webhookRoute } from "@/app/api/webhooks/sms/route";
import { POST as cronRoute } from "@/app/api/internal/notifications/route";
import { POST as creditRoute } from "@/app/api/accounts/[id]/credit/route";
import { postCredit, recordPayment, reverseTransaction } from "@/server/domain/ledger";
import {
  MAX_ATTEMPTS,
  deliverQueuedNotifications,
  dispatchDomainEvents,
  messageStateForTransaction,
  processNotifications,
  recordDeliveryReceipt,
} from "@/server/domain/notifications";
import { checkAccount } from "@/server/domain/reconciliation";
import { updateMyPreferences } from "@/server/domain/portal";
import type { SmsProvider } from "@/integrations/sms/provider";
import { actorFor, call, customerIn, freshDb, merchantWithShop, nextPhone, op, sessionCookieFor } from "../helpers";

let db: Db;
beforeEach(async () => {
  db = await freshDb();
});
afterEach(() => {
  delete process.env.SMS_WEBHOOK_SECRET;
  delete process.env.KREDI_CRON_SECRET;
});

/** Test provider: records what it was asked to send; can be told to fail. */
function provider(opts: { fail?: boolean } = {}) {
  const sent: { to: string; body: string }[] = [];
  let n = 0;
  const p: SmsProvider = {
    name: "test",
    async send(_db: Executor, to: string, body: string) {
      if (opts.fail) throw new Error("provider down");
      sent.push({ to, body });
      return { providerReference: `ref-${++n}` };
    },
  };
  return { p, sent };
}

const credit = (amountMinor: number, notify = true) => ({ amountMinor, operationId: op(), overrideLimit: false, notify });
const rows = (where?: ReturnType<typeof eq>) => (where ? db.select().from(notifications).where(where) : db.select().from(notifications));

describe("event-driven notifications (§31)", () => {
  it("credit → event → queued → sent, with what happened, amount, new balance, shop and time", async () => {
    const { ctx } = await merchantWithShop(db, "Hanout Salam");
    const phone = nextPhone();
    const c = await customerIn(db, ctx, { name: "Naima", phone });
    await dispatchDomainEvents(db); // welcome
    const r = await postCredit(db, ctx, c.id, credit(15_000));
    expect(await messageStateForTransaction(db, ctx.shop.id, r.transaction.id)).toBe("queued"); // requested, not yet dispatched
    const d = await dispatchDomainEvents(db);
    expect(d.queued).toBe(1);
    const { p, sent } = provider();
    const out = await deliverQueuedNotifications(db, { provider: p });
    expect(out.sent).toBeGreaterThanOrEqual(1);
    const msg = sent.find((m) => m.body.includes(r.transaction.reference))!;
    expect(msg.to).toBe(phone);
    expect(msg.body).toContain("Hanout Salam");
    expect(msg.body).toContain("150,00");
    expect(msg.body).toMatch(/Aujourd’hui \d{2}:\d{2}/);
    expect(await messageStateForTransaction(db, ctx.shop.id, r.transaction.id)).toBe("sent"); // never "delivered" without a receipt
  });

  it("payment, settled payment, reversal and welcome each produce their own message", async () => {
    const { ctx } = await merchantWithShop(db, "Hanout");
    const c = await customerIn(db, ctx);
    const cr = await postCredit(db, ctx, c.id, credit(10_000));
    await recordPayment(db, ctx, c.id, { amountMinor: 4_000, method: "cash", operationId: op(), notify: true });
    await recordPayment(db, ctx, c.id, { amountMinor: 6_000, method: "cash", operationId: op(), notify: true });
    const pay = await recordPayment(db, ctx, c.id, { amountMinor: 1, method: "cash", operationId: op(), notify: true }).catch((e: unknown) => e);
    expect(pay).toBeInstanceOf(Error); // nothing owed: refused, and no message
    const cr2 = await postCredit(db, ctx, c.id, credit(2_000));
    await reverseTransaction(db, ctx, cr2.transaction.id, { reason: "duplicate", operationId: op() });
    await dispatchDomainEvents(db);
    const { p, sent } = provider();
    await deliverQueuedNotifications(db, { provider: p });
    const bodies = sent.map((s) => s.body);
    expect(bodies.filter((b) => b.includes("ajouté à son carnet"))).toHaveLength(1);
    expect(bodies.filter((b) => b.includes("paiement de 40,00"))).toHaveLength(1);
    expect(bodies.filter((b) => b.includes("Votre compte est soldé"))).toHaveLength(1);
    expect(bodies.filter((b) => b.includes("a corrigé une opération"))).toHaveLength(1);
    expect(cr.transaction.reference).toBeTruthy();
  });

  it("a credit that reaches the limit says so in the same message (no second SMS)", async () => {
    const { ctx } = await merchantWithShop(db, "Hanout", 10_000);
    const c = await customerIn(db, ctx);
    await dispatchDomainEvents(db);
    await deliverQueuedNotifications(db, { provider: provider().p });
    await postCredit(db, ctx, c.id, credit(10_000));
    await dispatchDomainEvents(db);
    const { p, sent } = provider();
    await deliverQueuedNotifications(db, { provider: p });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body).toContain("Vous avez atteint votre limite de 100,00");
  });

  it("merchant unticks SMS, or shop disables messages → no message at all", async () => {
    const { ctx } = await merchantWithShop(db);
    const c = await customerIn(db, ctx);
    await postCredit(db, ctx, c.id, credit(1_000, false));
    const quiet = { ...ctx, shop: { ...ctx.shop, notifyCustomers: false } };
    await postCredit(db, quiet, c.id, credit(1_000, true));
    await dispatchDomainEvents(db);
    expect((await rows()).filter((n) => n.template === "credit")).toHaveLength(0);
  });

  it("one event never yields two messages, even if dispatched twice or concurrently", async () => {
    const { ctx } = await merchantWithShop(db);
    const c = await customerIn(db, ctx);
    await postCredit(db, ctx, c.id, credit(1_000));
    await Promise.all([dispatchDomainEvents(db), dispatchDomainEvents(db)]);
    await dispatchDomainEvents(db);
    expect((await rows()).filter((n) => n.template === "credit")).toHaveLength(1);
    // Every event is marked published exactly once.
    const unpublished = (await db.select().from(domainEvents)).filter((e) => !e.publishedAt);
    expect(unpublished).toHaveLength(0);
  });

  it("uses the customer's chosen language", async () => {
    const { ctx } = await merchantWithShop(db, "حانوت السلام");
    const phone = nextPhone();
    const c = await customerIn(db, ctx, { phone });
    await updateMyPreferences(db, await actorFor(db, phone), { locale: "ar" });
    await postCredit(db, ctx, c.id, credit(2_500));
    await dispatchDomainEvents(db);
    const { p, sent } = provider();
    await deliverQueuedNotifications(db, { provider: p });
    const body = sent.find((s) => s.body.includes("المرجع"))!.body;
    expect(body).toContain("حانوت السلام");
    expect(body).toContain("الباقي عليك");
    expect(body).not.toMatch(/[\u2066-\u2069]/); // no invisible isolate marks in an SMS
  });
});

describe("failure isolation (§31, §32)", () => {
  it("a failing provider never touches the ledger: retried with backoff, then FAILED after the cap", async () => {
    const { ctx } = await merchantWithShop(db);
    const c = await customerIn(db, ctx);
    const r = await postCredit(db, ctx, c.id, credit(3_000));
    await dispatchDomainEvents(db);
    const down = provider({ fail: true });
    let now = Date.now();
    for (let i = 1; i <= MAX_ATTEMPTS; i++) {
      await deliverQueuedNotifications(db, { provider: down.p, now: new Date(now) });
      now += 60 * 60_000; // past any backoff
    }
    const [n] = await rows(eq(notifications.transactionId, r.transaction.id));
    expect(n!.status).toBe("failed");
    expect(n!.attempts).toBe(MAX_ATTEMPTS);
    expect(await messageStateForTransaction(db, ctx.shop.id, r.transaction.id)).toBe("failed");
    // The money is exactly as posted, and reconciles.
    const [acc] = await db.select().from(customerAccounts).where(eq(customerAccounts.id, c.id));
    expect(acc!.balanceMinor).toBe(3_000);
    expect((await checkAccount(db, acc!)).result).toBe("match");
  });

  it("a provider failure between attempts keeps the message queued (not lost, not duplicated)", async () => {
    const { ctx } = await merchantWithShop(db);
    const c = await customerIn(db, ctx);
    const r = await postCredit(db, ctx, c.id, credit(3_000));
    await dispatchDomainEvents(db);
    await deliverQueuedNotifications(db, { provider: provider({ fail: true }).p });
    const [n1] = await rows(eq(notifications.transactionId, r.transaction.id));
    expect([n1!.status, n1!.attempts]).toEqual(["retrying", 1]);
    // Not due yet: nothing is sent before the backoff expires.
    const early = provider();
    await deliverQueuedNotifications(db, { provider: early.p });
    expect(early.sent.filter((s) => s.body.includes(r.transaction.reference))).toHaveLength(0);
    const later = provider();
    await deliverQueuedNotifications(db, { provider: later.p, now: new Date(Date.now() + 10 * 60_000) });
    expect(later.sent.filter((s) => s.body.includes(r.transaction.reference))).toHaveLength(1);
  });

  it("no provider configured → skipped with the reason, never 'sent'", async () => {
    const { ctx } = await merchantWithShop(db);
    const c = await customerIn(db, ctx);
    const r = await postCredit(db, ctx, c.id, credit(3_000));
    await processNotifications(db, { provider: null });
    expect(await messageStateForTransaction(db, ctx.shop.id, r.transaction.id)).toBe("no_provider");
  });

  it("an API credit answers 'posted' independently of message processing, which never throws", async () => {
    const { ctx } = await merchantWithShop(db);
    const c = await customerIn(db, ctx);
    const r = await call(creditRoute, { cookie: await sessionCookieFor(db, ctx.userId), params: { id: c.id }, body: { amountMinor: 700, operationId: op() } });
    expect([r.status, r.json.status]).toEqual([200, "posted"]);
    expect(await processNotifications(db, { provider: provider({ fail: true }).p })).not.toBeNull();
  });
});

describe("preferences (§33)", () => {
  it("a customer who opted out gets no SMS; the merchant sees why", async () => {
    const { ctx } = await merchantWithShop(db);
    const phone = nextPhone();
    const c = await customerIn(db, ctx, { phone });
    await updateMyPreferences(db, await actorFor(db, phone), { smsOptOut: true });
    const r = await postCredit(db, ctx, c.id, credit(1_000));
    await dispatchDomainEvents(db);
    const { p, sent } = provider();
    await deliverQueuedNotifications(db, { provider: p });
    expect(sent.filter((s) => s.to === phone)).toHaveLength(0);
    expect(await messageStateForTransaction(db, ctx.shop.id, r.transaction.id)).toBe("opted_out");
  });

  it("opting out after a message was queued still stops it", async () => {
    const { ctx } = await merchantWithShop(db);
    const phone = nextPhone();
    const c = await customerIn(db, ctx, { phone });
    await postCredit(db, ctx, c.id, credit(1_000));
    await dispatchDomainEvents(db);
    await db.update(customers).set({ smsOptOut: true }).where(eq(customers.phone, phone));
    const { p, sent } = provider();
    await deliverQueuedNotifications(db, { provider: p });
    expect(sent).toHaveLength(0);
  });
});

describe("delivery receipts (§32)", () => {
  it("only a signed provider receipt makes a message 'delivered'", async () => {
    const { ctx } = await merchantWithShop(db);
    const c = await customerIn(db, ctx);
    const r = await postCredit(db, ctx, c.id, credit(1_000));
    await processNotifications(db, { provider: provider().p });
    const [n] = await rows(eq(notifications.transactionId, r.transaction.id));
    expect(n!.status).toBe("sent");

    const body = JSON.stringify({ providerReference: n!.providerReference, status: "delivered" });
    // Disabled without a secret.
    expect((await webhook(body, "00")).status).toBe(404);
    process.env.SMS_WEBHOOK_SECRET = "webhook-secret";
    expect((await webhook(body, "deadbeef")).status).toBe(403);
    const sig = createHmac("sha256", "webhook-secret").update(body).digest("hex");
    expect((await webhook(body, sig)).status).toBe(200);
    expect(await messageStateForTransaction(db, ctx.shop.id, r.transaction.id)).toBe("delivered");
    // A late "failed" receipt cannot move it backwards; unknown references change nothing.
    expect((await recordDeliveryReceipt(db, n!.providerReference!, "failed")).updated).toBe(false);
    expect((await recordDeliveryReceipt(db, "nope", "delivered")).updated).toBe(false);
  });

  it("the scheduler endpoint is closed without its secret", async () => {
    const req = (auth?: string) => new Request("https://kredi.test/api/internal/notifications", { method: "POST", headers: auth ? { authorization: auth } : {} });
    expect((await cronRoute(req())).status).toBe(404);
    process.env.KREDI_CRON_SECRET = "cron-secret-value";
    expect((await cronRoute(req("Bearer wrong"))).status).toBe(403);
    expect((await cronRoute(req("Bearer cron-secret-value"))).status).toBe(200);
  });
});

function webhook(body: string, sig: string) {
  return webhookRoute(new Request("https://kredi.test/api/webhooks/sms", { method: "POST", body, headers: { "x-kredi-signature": sig } }));
}
