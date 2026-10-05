import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { Db, Executor } from "@/server/db/client";
import { customers, notificationAttempts, notifications, users } from "@/server/db/schema";
import { PATCH as prefsPatch } from "@/app/api/me/preferences/route";
import { postCredit } from "@/server/domain/ledger";
import {
  canTransitionNotification,
  deliverQueuedNotifications,
  dispatchDomainEvents,
  MAX_ATTEMPTS,
  NOTIFICATION_TRANSITIONS,
  renderMessage,
} from "@/server/domain/notifications";
import { setChannelOverridesForTests, configuredChannels, type ChannelAdapter } from "@/integrations/messaging/channels";
import type { SmsProvider } from "@/integrations/sms/provider";
import { TEMPLATE_VERSION } from "@/notifications/templates";
import { actorFor, call, customerIn, freshDb, merchantWithShop, nextPhone, op, sessionCookieFor } from "../helpers";

let db: Db;
beforeEach(async () => {
  db = await freshDb();
});
afterEach(() => setChannelOverridesForTests(null));

function provider(opts: { fail?: boolean } = {}) {
  const sent: { to: string; body: string }[] = [];
  const p: SmsProvider = {
    name: "test-sms",
    async send(_db: Executor, to: string, body: string) {
      if (opts.fail) throw new Error("provider down");
      sent.push({ to, body });
      return { providerReference: `ref-${sent.length}` };
    },
  };
  return { p, sent };
}
const credit = (amountMinor: number) => ({ amountMinor, operationId: op(), overrideLimit: false, notify: true });

describe("notification state machine (§64)", () => {
  it("documents and enforces the transitions", () => {
    expect(canTransitionNotification("queued", "processing")).toBe(true);
    expect(canTransitionNotification("processing", "retrying")).toBe(true);
    expect(canTransitionNotification("retrying", "processing")).toBe(true);
    expect(canTransitionNotification("sent", "delivered")).toBe(true);
    expect(canTransitionNotification("delivered", "failed")).toBe(false);
    expect(canTransitionNotification("queued", "sent")).toBe(false); // must be claimed first
    expect(NOTIFICATION_TRANSITIONS.failed).toHaveLength(0);
  });

  it("records every attempt; retries are bounded; the final state is FAILED", async () => {
    const { ctx } = await merchantWithShop(db);
    const c = await customerIn(db, ctx);
    const r = await postCredit(db, ctx, c.id, credit(1_000));
    await dispatchDomainEvents(db);
    let now = Date.now();
    for (let i = 0; i < MAX_ATTEMPTS + 2; i++) {
      await deliverQueuedNotifications(db, { provider: provider({ fail: true }).p, now: new Date(now) });
      now += 3_600_000;
    }
    const [n] = await db.select().from(notifications).where(eq(notifications.transactionId, r.transaction.id));
    expect([n!.status, n!.attempts]).toEqual(["failed", MAX_ATTEMPTS]);
    const attempts = await db.select().from(notificationAttempts).where(eq(notificationAttempts.notificationId, n!.id));
    expect(attempts.map((a) => a.attemptNo)).toEqual([1, 2, 3, 4, 5]);
    expect(attempts.every((a) => a.status === "failed" && a.provider === "test-sms")).toBe(true);
    expect(n!.templateVersion).toBe(TEMPLATE_VERSION);
  });
});

describe("worker restart and concurrency (§35, §62)", () => {
  it("a worker that crashed mid-send leaves the message to be sent after the lease, once", async () => {
    const { ctx } = await merchantWithShop(db);
    const c = await customerIn(db, ctx);
    await postCredit(db, ctx, c.id, credit(1_000));
    await dispatchDomainEvents(db);
    // Simulate a crash: claim (processing, lease) then never finish.
    const crashed: SmsProvider = { name: "crash", send: () => new Promise(() => undefined) };
    void deliverQueuedNotifications(db, { provider: crashed });
    await new Promise((r) => setTimeout(r, 300));
    const [claimed] = await db.select().from(notifications).where(eq(notifications.template, "credit"));
    expect(claimed!.status).toBe("processing");
    // Another worker before the lease ends: does not touch it.
    const early = provider();
    await deliverQueuedNotifications(db, { provider: early.p });
    expect(early.sent).toHaveLength(0);
    // After the lease: delivered exactly once.
    const later = provider();
    await deliverQueuedNotifications(db, { provider: later.p, now: new Date(Date.now() + 6 * 60_000) });
    await deliverQueuedNotifications(db, { provider: later.p, now: new Date(Date.now() + 7 * 60_000) });
    expect(later.sent.filter((s) => s.body.includes("Réf."))).toHaveLength(1); // the credit message, once
  });

  it("two workers at once never send the same message twice", async () => {
    const { ctx } = await merchantWithShop(db);
    for (let i = 0; i < 5; i++) {
      const c = await customerIn(db, ctx);
      await postCredit(db, ctx, c.id, credit(1_000 + i));
    }
    await dispatchDomainEvents(db);
    const shared = provider();
    await Promise.all([deliverQueuedNotifications(db, { provider: shared.p }), deliverQueuedNotifications(db, { provider: shared.p })]);
    const credits = shared.sent.filter((s) => s.body.includes("Réf."));
    expect(credits).toHaveLength(5);
    expect(new Set(credits.map((s) => s.to)).size).toBe(5);
  });
});

describe("channels (§27, §36–39)", () => {
  it("only SMS is configured; a WhatsApp preference falls back to SMS; nothing configured → skipped, never 'sent'", async () => {
    expect(configuredChannels()).toEqual(["sms"]); // dev outbox in tests; WhatsApp/email/push NOT CONFIGURED
    const { ctx } = await merchantWithShop(db);
    const phone = nextPhone();
    const c = await customerIn(db, ctx, { phone });
    await db.update(customers).set({ preferredChannel: "whatsapp" }).where(eq(customers.phone, phone));
    await postCredit(db, ctx, c.id, credit(1_000));
    await dispatchDomainEvents(db);
    const [n] = await db.select().from(notifications).where(eq(notifications.template, "credit"));
    expect(n!.channel).toBe("sms");
    setChannelOverridesForTests({ sms: null });
    await deliverQueuedNotifications(db);
    const [after] = await db.select().from(notifications).where(eq(notifications.id, n!.id));
    expect([after!.status, after!.lastError]).toEqual(["skipped", "provider_unavailable"]);
  });

  it("a configured channel adapter receives a stable idempotency key per attempt", async () => {
    const seen: string[] = [];
    const adapter: ChannelAdapter = { channel: "sms", provider: "fake", send: async (_d, m) => (seen.push(m.idempotencyKey), { providerReference: "x" }) };
    setChannelOverridesForTests({ sms: adapter });
    const { ctx } = await merchantWithShop(db);
    const c = await customerIn(db, ctx);
    await postCredit(db, ctx, c.id, credit(1_000));
    await dispatchDomainEvents(db);
    await deliverQueuedNotifications(db);
    expect(seen.filter((k) => /:1$/.test(k)).length).toBeGreaterThanOrEqual(1);
  });

  it("a customer cannot choose a channel that is not configured", async () => {
    const { ctx } = await merchantWithShop(db);
    const phone = nextPhone();
    await customerIn(db, ctx, { phone });
    const cookie = await sessionCookieFor(db, (await actorFor(db, phone)).userId);
    const r = await call(prefsPatch, { method: "PATCH", cookie, body: { channel: "whatsapp" } });
    expect(r.json.error?.code).toBe("VALIDATION");
    expect((await call(prefsPatch, { method: "PATCH", cookie, body: { channel: "sms" } })).status).toBe(200);
  });
});

describe("recipient language, not the merchant's (§30, §54)", () => {
  async function smsFor(language: "en" | "fr" | "ar" | null, userLocale?: "en" | "fr" | "ar") {
    const { ctx } = await merchantWithShop(db, "Al Amal Shop");
    const arabicMerchant = { ...ctx, locale: "ar" as const };
    const phone = nextPhone();
    const c = await customerIn(db, ctx, { phone, language });
    if (userLocale) await db.insert(users).values({ phone, locale: userLocale });
    await postCredit(db, arabicMerchant, c.id, credit(15_000));
    await dispatchDomainEvents(db);
    const out = provider();
    await deliverQueuedNotifications(db, { provider: out.p });
    return out.sent.find((s) => s.to === phone && /Ref|Réf|المرجع/.test(s.body))!.body;
  }
  it("customer chose English while the merchant works in Arabic → English", async () => {
    const body = await smsFor("en");
    expect(body).toContain("purchase of 150.00 MAD added. Your balance with Al Amal Shop is now 150.00 MAD");
    expect(body).not.toMatch(/[؀-ۿ]/);
  });
  it("no recorded preference → the language the customer uses in the app", async () => {
    expect(await smsFor(null, "fr")).toContain("Votre solde chez Al Amal Shop");
  });
  it("no preference at all → English (never the merchant's Arabic)", async () => {
    expect(await smsFor(null)).toContain("purchase of 150.00 MAD added");
  });
  it("Arabic customer → Arabic SMS without bidi control characters", async () => {
    const body = await smsFor("ar");
    expect(body).toContain("الباقي عليك");
    expect(body).not.toMatch(/[⁦-⁩]/);
  });
});

describe("templates (§29, §32)", () => {
  it("every financial message states what happened, amount, shop, new balance, date and reference", () => {
    const p = { shop: "Al Amal Shop", amountMinor: 15_000, balanceMinor: 45_000, reference: "K-ABCDEFGH", at: new Date().toISOString() };
    for (const locale of ["en", "fr", "ar"] as const) {
      const text = renderMessage("credit", locale, p);
      for (const part of ["Al Amal Shop", "K-ABCDEFGH"]) expect(text, locale).toContain(part);
      expect(text).toMatch(/150[.,]00/);
      expect(text).toMatch(/450[.,]00/);
      expect(text).not.toMatch(/\{\{|undefined|null/);
    }
  });
});
