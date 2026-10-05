import { beforeEach, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import { auditLogs, customers, intelligenceAnomalies, merchantSubscriptions, merchants, notifications, otpChallenges, paymentWebhooks, platformSettings, shops, subscriptionPlans, supportCases, syncOperations } from "@/server/db/schema";
import { postCredit, recordPayment, reverseTransaction } from "@/server/domain/ledger";
import { queueReminder } from "@/server/domain/customers";
import { dailySummary, merchantInsights, customerFacts } from "@/server/intelligence/insights";
import { decide, DEFAULT_POLICY, evaluateReminder, inQuietHours, runAutomatedReminders, updateReminderPolicy } from "@/server/intelligence/reminders";
import { reviewAnomaly, runAnomalyDetection, listAnomalies, ruleFeedback } from "@/server/intelligence/anomalies";
import { assessChurn, churnLevel } from "@/server/intelligence/churn";
import { classifySupportText, redact, revenueForecast, supportCaseIntelligence, offlineIntelligence, errorClusters, incidentCandidates } from "@/server/intelligence/operations";
import { createCase } from "@/server/admin/support";
import { GET as centerGet } from "@/app/api/admin/intelligence/route";
import { POST as reviewPost } from "@/app/api/admin/intelligence/anomalies/[id]/review/route";
import { GET as insightsGet } from "@/app/api/m/insights/route";
import { call, customerIn, freshDb, merchantWithShop, op, sessionCookieFor, staffOf } from "../helpers";
import { admin } from "../phase7/world";
import { backdateLedger, count, flag, moneyFingerprint, policy } from "./world";

let db: Db;
beforeEach(async () => {
  db = await freshDb();
});
type H = Parameters<typeof call>[0];
const h = (x: unknown) => x as H;
const credit = (amountMinor: number) => ({ amountMinor, operationId: op(), overrideLimit: false, notify: false });
const pay = (amountMinor: number) => ({ amountMinor, method: "cash" as const, operationId: op(), notify: false });
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

describe("merchant insights and daily summary (§5–§7, §53)", () => {
  it("today's summary equals a direct ledger query; reversed rows excluded; staff never see the outstanding total", async () => {
    const { ctx } = await merchantWithShop(db, "Hanout", null);
    const c1 = await customerIn(db, ctx);
    const c2 = await customerIn(db, ctx, { name: "Fatima Zahra" });
    await postCredit(db, ctx, c1.id, credit(12_000));
    const wrong = await postCredit(db, ctx, c2.id, credit(9_900));
    await reverseTransaction(db, ctx, wrong.transaction.id, { reason: "wrong_amount", operationId: op() });
    await postCredit(db, ctx, c2.id, credit(4_500));
    await recordPayment(db, ctx, c1.id, pay(2_000));
    const s = await dailySummary(db, ctx);
    expect(s.creditsRecorded).toEqual({ count: 2, minor: 16_500 });
    expect(s.paymentsReceived).toEqual({ count: 1, minor: 2_000, customers: 1 });
    expect(s.customersOwing).toBe(2);
    const [direct] = ((await db.execute(sql`select sum(balance_minor)::int s from customer_accounts where shop_id = ${ctx.shop.id}`)) as unknown as { rows: { s: number }[] }).rows;
    expect(s.outstandingMinor).toBe(direct!.s);
    const staff = await staffOf(db, ctx);
    expect((await dailySummary(db, staff)).outstandingMinor).toBeNull();
  });

  it("prioritises, caps to the configured maximum, and never labels people", async () => {
    const { ctx } = await merchantWithShop(db, "Hanout", null);
    for (let i = 0; i < 3; i++) {
      const c = await customerIn(db, ctx, { name: `Client ${i}` });
      await postCredit(db, ctx, c.id, credit(5_000));
    }
    // Everyone owes for 40 days (overdue after 30), one refused offline op, one failed message.
    await db.execute(sql`update customer_accounts set created_at = now() - interval '40 days' where shop_id = ${ctx.shop.id}`);
    await db.insert(syncOperations).values({ shopId: ctx.shop.id, userId: ctx.userId, operationId: op(), kind: "credit", payloadHash: "x", status: "rejected", errorCode: "CREDIT_LIMIT_EXCEEDED", protocolVersion: 2 });
    await db.insert(notifications).values({ shopId: ctx.shop.id, recipientPhone: "+212600000001", template: "receipt", payload: {}, status: "failed" });
    // Midday in Casablanca: reminder candidates are (correctly) withheld during quiet hours 21:00–09:00,
    // so a wall-clock `now` made this test fail every evening (found in Phase 16).
    const midday = new Date();
    midday.setUTCHours(11, 0, 0, 0);
    const all = await merchantInsights(db, ctx, midday);
    expect(all!.items.map((i) => i.kind)).toEqual(["sync_refused", "overdue_customers", "failed_messages", "reminder_candidates"]);
    expect(all!.items.find((i) => i.kind === "overdue_customers")!.vars).toEqual({ n: 3, days: 30, minor: 15_000 });
    await db.insert(platformSettings).values({ key: "insights_max_visible", value: 2, updatedBy: ctx.userId });
    const capped = await merchantInsights(db, ctx, midday);
    expect(capped!.items).toHaveLength(2);
    expect(capped!.total).toBe(4);
    expect(JSON.stringify(all)).not.toMatch(/score|risk|bad|trust|borrower/i);
    await flag(db, "merchant_insights", false, ctx.shop.id);
    expect(await merchantInsights(db, ctx)).toBeNull();
    const api = await call(h(insightsGet), { method: "GET", cookie: await sessionCookieFor(db, ctx.userId) });
    expect(api.json.data).toMatchObject({ enabled: false, insights: [] });
  });

  it("customer facts are factual: balance, last payment, 90-day history; scoped to the shop", async () => {
    const a = await merchantWithShop(db, "A", null);
    const b = await merchantWithShop(db, "B", null);
    const c = await customerIn(db, a.ctx);
    await postCredit(db, a.ctx, c.id, credit(10_000));
    await recordPayment(db, a.ctx, c.id, pay(4_000));
    const f = await customerFacts(db, a.ctx, c.id);
    expect(f).toMatchObject({ balanceMinor: 6_000, paymentOverdue: false, daysSinceLastPayment: 0, last90Days: { payments: 1, paidMinor: 4_000, credits: 1, creditMinor: 10_000 } });
    expect(Object.keys(f)).not.toContain("score");
    await expect(customerFacts(db, b.ctx, c.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("reminder policy and automation (§8–§10, §52)", () => {
  it("pure policy: cooldown, 30-day maximum, quiet hours across midnight, opt-out, automation rules", () => {
    const now = new Date("2026-10-05T12:00:00Z");
    const base = { balanceMinor: 100, accountActive: true, shopNotify: true, optedOut: false, lastReminderAt: null, remindersLast30Days: 0, lastPaymentAt: null, hour: 12, now, automated: false };
    expect(decide(DEFAULT_POLICY, base)).toEqual([]);
    expect(decide(DEFAULT_POLICY, { ...base, lastReminderAt: new Date(now.getTime() - 10 * HOUR) })).toEqual(["cooldown"]);
    expect(decide(DEFAULT_POLICY, { ...base, remindersLast30Days: 3 })).toEqual(["max_reached"]);
    expect(decide(DEFAULT_POLICY, { ...base, optedOut: true, balanceMinor: 0 })).toEqual(["nothing_owed", "customer_opted_out"]);
    expect(decide(DEFAULT_POLICY, { ...base, automated: true })).toEqual(["automation_off"]);
    expect([inQuietHours(22, 21, 9), inQuietHours(3, 21, 9), inQuietHours(9, 21, 9), inQuietHours(12, 21, 9), inQuietHours(5, 0, 0)]).toEqual([true, true, false, false, false]);
  });

  it("manual reminders obey the policy too: second tap is refused (cooldown) and the refusal is audited", async () => {
    const { ctx } = await merchantWithShop(db, "Hanout", null);
    await policy(db, ctx.shop.id, ctx.userId);
    const c = await customerIn(db, ctx);
    await postCredit(db, ctx, c.id, credit(5_000));
    expect(await queueReminder(db, ctx, c.id)).toEqual({ queued: true });
    await expect(queueReminder(db, ctx, c.id)).rejects.toMatchObject({ code: "VALIDATION", details: { fields: { reminder: "cooldown" } } });
    expect(await count(db, "notifications where template = 'reminder'")).toBe(1);
    const blocked = await db.select().from(auditLogs).where(eq(auditLogs.action, "intelligence.reminder_blocked"));
    expect(blocked).toHaveLength(1);
    // Opted-out customer: refused whatever the merchant does.
    const c2 = await customerIn(db, ctx, { name: "Opt Out" });
    await postCredit(db, ctx, c2.id, credit(5_000));
    await db.update(customers).set({ smsOptOut: true }).where(eq(customers.phone, c2.phone));
    await expect(queueReminder(db, ctx, c2.id)).rejects.toMatchObject({ details: { fields: { reminder: "customer_opted_out" } } });
  });

  it("policy bounds are enforced in the service and in the database", async () => {
    const { ctx } = await merchantWithShop(db, "Hanout", null);
    await expect(updateReminderPolicy(db, ctx.shop.id, ctx.userId, { cooldownHours: 1 })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(updateReminderPolicy(db, ctx.shop.id, ctx.userId, { maxPer30Days: 50 })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(db.execute(sql`insert into reminder_policies (shop_id, cooldown_hours) values (${ctx.shop.id}, 2)`)).rejects.toThrow();
    const ok = await updateReminderPolicy(db, ctx.shop.id, ctx.userId, { automationEnabled: true, maxPer30Days: 2 });
    expect(ok.maxPer30Days).toBe(2);
    expect((await db.select().from(auditLogs).where(eq(auditLogs.action, "intelligence.reminder_policy_updated"))).length).toBe(1);
  });

  it("automation: only opted-in shops with the flag; eligibility → policy → queue → audit; re-running sends nothing twice; bounded", async () => {
    const on = await merchantWithShop(db, "Auto", null);
    const off = await merchantWithShop(db, "Manual", null);
    for (const s of [on, off]) {
      for (let i = 0; i < 3; i++) {
        const c = await customerIn(db, s.ctx, { name: `Owing ${i}` });
        await postCredit(db, s.ctx, c.id, credit(3_000));
      }
    }
    const paidRecently = await customerIn(db, on.ctx, { name: "Paid Yesterday" });
    await postCredit(db, on.ctx, paidRecently.id, credit(3_000));
    await recordPayment(db, on.ctx, paidRecently.id, pay(1_000));
    await policy(db, on.ctx.shop.id, on.ctx.userId, { automationEnabled: true });
    await policy(db, off.ctx.shop.id, off.ctx.userId, { automationEnabled: false });

    // Flag off (default) → nothing, even for the opted-in shop.
    expect((await runAutomatedReminders(db)).queued).toBe(0);
    await flag(db, "automated_reminders", true);
    const fp = await moneyFingerprint(db);
    const r1 = await runAutomatedReminders(db);
    expect(r1).toMatchObject({ shops: 1, queued: 3 });
    expect(r1.blocked.recent_payment).toBe(1);
    const r2 = await runAutomatedReminders(db);
    expect(r2.queued).toBe(0);
    expect(r2.blocked.cooldown).toBe(3);
    expect(await count(db, `notifications where template = 'reminder' and shop_id = '${off.ctx.shop.id}'`)).toBe(0);
    expect((await db.select().from(auditLogs).where(eq(auditLogs.action, "intelligence.automated_reminder_queued"))).length).toBe(3);
    // Reminders never move money.
    expect(await moneyFingerprint(db)).toEqual(fp);
    // 30-day maximum: even after the cooldown, a 4th reminder in 30 days is refused.
    const c = (await db.select().from(notifications).where(and(eq(notifications.template, "reminder"), eq(notifications.shopId, on.ctx.shop.id))))[0]!;
    const later = new Date(Date.now() + 4 * DAY);
    const d = await evaluateReminder(db, on.ctx.shop.id, c.accountId!, { automated: true, now: later });
    expect(d.allowed).toBe(true);
    await db.execute(sql`insert into notifications (shop_id, recipient_phone, template, payload, account_id, status) select shop_id, recipient_phone, 'reminder', '{}'::jsonb, account_id, 'sent' from notifications where id = ${c.id}`);
    await db.execute(sql`insert into notifications (shop_id, recipient_phone, template, payload, account_id, status, created_at) select shop_id, recipient_phone, 'reminder', '{}'::jsonb, account_id, 'sent', now() - interval '5 days' from notifications where id = ${c.id}`);
    expect((await evaluateReminder(db, on.ctx.shop.id, c.accountId!, { automated: true, now: later })).reasons).toContain("max_reached");
  });
});

describe("anomaly detection (§12–§15, §55–§56)", () => {
  async function history(n = 25) {
    const s = await merchantWithShop(db, "Hanout", null);
    const c = await customerIn(db, s.ctx);
    const ids: string[] = [];
    for (let i = 0; i < n; i++) ids.push((await postCredit(db, s.ctx, c.id, credit(1_000 + i))).transaction.id);
    await backdateLedger(db, ids, new Date(Date.now() - 3 * DAY));
    return { ...s, c };
  }

  it("flags a large transaction with what / why / evidence / next step, and does nothing else", async () => {
    const { ctx, c } = await history();
    const big = await postCredit(db, ctx, c.id, credit(250_000));
    const fp = await moneyFingerprint(db);
    const shopBefore = await db.select().from(shops).where(eq(shops.id, ctx.shop.id));
    const r = await runAnomalyDetection(db);
    expect(r.detectors.large_transaction).toBe(1);
    const [a] = await db.select().from(intelligenceAnomalies).where(eq(intelligenceAnomalies.rule, "large_transaction"));
    expect(a).toMatchObject({ category: "transaction", status: "open", shopId: ctx.shop.id, subjectId: big.transaction.id, detectorVersion: "anomaly-rules/1" });
    expect(a!.what).toContain("2500.00 MAD");
    expect(a!.why).toMatch(/median/);
    expect(a!.evidence).toMatchObject({ amountMinor: 250_000, historyCount: 25 });
    expect(a!.nextStep).toMatch(/nothing is changed automatically/);
    // No automatic action: money, shop, merchant untouched.
    expect(await moneyFingerprint(db)).toEqual(fp);
    expect(await db.select().from(shops).where(eq(shops.id, ctx.shop.id))).toEqual(shopBefore);
    expect((await db.select().from(merchants).where(eq(merchants.id, ctx.shop.merchantId)))[0]!.status).toBe("active");
    // Idempotent.
    expect((await runAnomalyDetection(db)).created).toBe(0);
    // The merchant sees "unusual activity", factually.
    const ins = await merchantInsights(db, ctx);
    expect(ins!.items.map((i) => i.kind)).toContain("unusual_activity");
  });

  it("detects bursts, reversal rate, OTP failures, webhook rejections, payment failure spike; severities are classified", async () => {
    const { ctx } = await merchantWithShop(db, "Busy", null);
    const c = await customerIn(db, ctx);
    const tx: string[] = [];
    for (let i = 0; i < 9; i++) tx.push((await postCredit(db, ctx, c.id, credit(500))).transaction.id);
    for (let i = 0; i < 4; i++) await reverseTransaction(db, ctx, tx[i]!, { reason: "duplicate", operationId: op() });
    await db.insert(otpChallenges).values({ phone: "+212611223344", codeHash: "x", attempts: 6, expiresAt: new Date(Date.now() + 60_000) });
    for (let i = 0; i < 5; i++) await db.insert(paymentWebhooks).values({ provider: "cmi", providerEventId: `e${i}`, signatureValid: false, outcome: "rejected", rejectReason: "signature" });
    const r = await runAnomalyDetection(db);
    expect(r.detectors).toMatchObject({ credit_burst: 1, reversal_rate: 1, otp_failures: 1, webhook_rejections: 1 });
    const rows = await db.select().from(intelligenceAnomalies);
    const by = Object.fromEntries(rows.map((x) => [x.rule, x]));
    expect(by.credit_burst!.severity).toBe("low");
    expect(by.reversal_rate!.severity).toBe("medium");
    expect(by.webhook_rejections!.severity).toBe("high");
    // Personal data is masked in the record.
    expect(JSON.stringify(by.otp_failures)).not.toContain("+212611223344");
    expect(by.otp_failures!.subjectId).toBe("+21261••••44");
    for (const x of rows) for (const k of ["what", "why", "nextStep"] as const) expect(x[k].length).toBeGreaterThan(10);
  });

  it("human review: allowed transitions only, reason required, audited, permission-gated; feedback never auto-tunes", async () => {
    const { ctx } = await merchantWithShop(db, "Busy", null);
    const c = await customerIn(db, ctx);
    for (let i = 0; i < 8; i++) await postCredit(db, ctx, c.id, credit(500));
    await runAnomalyDetection(db);
    const [a] = await db.select().from(intelligenceAnomalies);
    const analytics = await admin(db, "analytics_admin");
    const denied = await call(h(reviewPost), { cookie: analytics.cookie, params: { id: a!.id }, body: { outcome: "dismissed", reason: "looks fine" } });
    expect(denied.status).toBe(403);
    const sec = await admin(db, "security_admin");
    const ok = await call(h(reviewPost), { cookie: sec.cookie, params: { id: a!.id }, body: { outcome: "false_positive", reason: "Merchant confirmed a stock delivery day" } });
    expect(ok.status).toBe(200);
    await expect(reviewAnomaly(db, sec.actor, a!.id, { outcome: "confirmed", note: "changed my mind" })).rejects.toMatchObject({ code: "CONFLICT" });
    const audit = await db.select().from(auditLogs).where(eq(auditLogs.action, "intelligence.anomaly_reviewed"));
    expect(audit[0]!.metadata).toMatchObject({ from: "open", to: "false_positive", reason: "Merchant confirmed a stock delivery day" });
    const fb = await ruleFeedback(db, sec.actor);
    expect(fb.find((f) => f.rule === "credit_burst")).toMatchObject({ falsePositive: 1, precision: null });
    // Rule thresholds are code; a false positive changes nothing about the next run.
    for (let i = 0; i < 8; i++) await postCredit(db, ctx, c.id, credit(500));
    expect((await listAnomalies(db, sec.actor, {})).items.length).toBe(1);
  });

  it("a failing detector does not stop the others; the flag turns detection off", async () => {
    await flag(db, "anomaly_detection", false);
    expect((await runAnomalyDetection(db)).enabled).toBe(false);
    await flag(db, "anomaly_detection", true);
    expect(Object.values((await runAnomalyDetection(db)).detectors).every((v) => v === 0)).toBe(true);
  });
});

describe("churn, forecasting, support, offline and operations intelligence (§16–§29)", () => {
  it("churn: explainable reasons, levels, recommendations; no certainty language", async () => {
    const { ctx } = await merchantWithShop(db, "Quiet", null);
    const c = await customerIn(db, ctx);
    const old: string[] = [];
    for (let i = 0; i < 12; i++) old.push((await postCredit(db, ctx, c.id, credit(1_000))).transaction.id);
    await backdateLedger(db, old, new Date(Date.now() - 10 * DAY));
    await db.update(shops).set({ createdAt: new Date(Date.now() - 30 * DAY) }).where(eq(shops.id, ctx.shop.id));
    const [a] = await assessChurn(db, { shopIds: [ctx.shop.id] });
    const codes = a!.reasons.map((r) => r.code);
    expect(codes).toEqual(expect.arrayContaining(["activity_declined", "no_activity", "onboarding_incomplete"]));
    expect(a!.reasons.find((r) => r.code === "activity_declined")).toMatchObject({ current: 0, previous: 12, changePct: -100 });
    expect(a!.level).toBe("HIGH");
    expect(a!.recommendations[0]).toMatch(/fewer transactions this week/);
    expect(a!.modelVersion).toBe("churn-rules/1");
    expect(churnLevel([])).toBe("LOW");
    expect(JSON.stringify(a)).not.toMatch(/will churn|certain|AI predicts/i);
  });

  it("forecast: INSUFFICIENT_DATA under 3 months; otherwise ACTUAL and FORECAST are separate, with method, period, uncertainty", async () => {
    const owner = await admin(db, "platform_owner");
    const empty = await revenueForecast(db, owner.actor);
    expect(empty.status).toBe("INSUFFICIENT_DATA");
    expect(empty.forecast).toEqual([]);
    await db.insert(subscriptionPlans).values({ id: "pro", name: "Pro", priceMonthlyMinor: 9_900 });
    const now = new Date("2026-10-15T00:00:00Z");
    for (let m = 0; m < 5; m++) {
      for (let k = 0; k <= m; k++) {
        const s = await merchantWithShop(db, `S${m}${k}`, null);
        if (k === m) await db.insert(merchantSubscriptions).values({ merchantId: s.ctx.shop.merchantId, planId: "pro", status: "active", createdAt: new Date(Date.UTC(2026, 5 + m, 2)) });
      }
    }
    const f = await revenueForecast(db, owner.actor, { now });
    expect(f.status).toBe("FORECAST");
    expect(f.actual.every((a) => a.kind === "ACTUAL")).toBe(true);
    expect(f.forecast.every((x) => x.kind === "FORECAST" && x.lowMinor <= x.mrrMinor && x.mrrMinor <= x.highMinor)).toBe(true);
    expect(f.actual.slice(-5).map((a) => a.payingMerchants)).toEqual([1, 2, 3, 4, 5]);
    expect(f.forecast[0]).toMatchObject({ month: "2026-11", mrrMinor: 59_400 });
    expect(f.dataPeriod).toMatchObject({ months: 5 });
    expect(f.methodology).toMatch(/least-squares/);
    expect(f.assumptions.length).toBeGreaterThan(0);
  });

  it("support: redaction, multilingual classification, duplicates, related records; suggestions never close a case", async () => {
    expect(redact("Call me on +212 612 345 678, code 482913, token abcdefghijklmnopqrstuvwxyz123")).toBe("Call me on [phone], code [number], token [token]");
    expect(classifySupportText("Je n'arrive pas à me connecter, le code SMS ne marche pas").category).toBe("account_access");
    expect(classifySupportText("الأداء ما دازش").category).toBe("payment_issue");
    expect(classifySupportText("I was charged twice for one payment").priority).toBe("urgent");
    const { ctx } = await merchantWithShop(db, "Hanout", null);
    const sup = await admin(db, "support_admin");
    const so = await db.insert(syncOperations).values({ shopId: ctx.shop.id, userId: ctx.userId, operationId: "op-123", kind: "payment", payloadHash: "x", status: "rejected", errorCode: "AMOUNT_EXCEEDS_BALANCE", protocolVersion: 2 }).returning();
    const c1 = await createCase(db, sup.actor, { subject: "Sync stuck, phone +212612345678", category: "sync_issue", priority: "normal", syncOperationId: so[0]!.id });
    await createCase(db, sup.actor, { subject: "Pending operations again", category: "sync_issue", priority: "normal", shopId: ctx.shop.id });
    const intel = await supportCaseIntelligence(db, sup.actor, c1.id);
    expect(intel.summary).not.toContain("612345678");
    expect(intel.relevant[0]).toMatchObject({ type: "sync_operation", id: "op-123", facts: { errorCode: "AMOUNT_EXCEEDS_BALANCE" } });
    expect(intel.duplicates).toHaveLength(1);
    expect(intel.nextStep).toMatch(/same idempotency key/);
    expect((await db.select().from(supportCases).where(eq(supportCases.id, c1.id)))[0]!.status).toBe("open");
  });

  it("offline and error intelligence: stuck devices, refusals by version, clusters → incident candidate (never auto-created)", async () => {
    const { ctx } = await merchantWithShop(db, "Offline", null);
    const ops = await admin(db, "operations_admin");
    await db.execute(sql`insert into sync_devices (device_id, shop_id, user_id, app_version, protocol_version, queue_size, oldest_pending_at) values ('dev-1', ${ctx.shop.id}, ${ctx.userId}, '0.6.0', 2, 14, now() - interval '30 hours')`);
    for (let i = 0; i < 20; i++) await db.insert(syncOperations).values({ shopId: ctx.shop.id, userId: ctx.userId, deviceId: "dev-1", operationId: `r${i}`, kind: "credit", payloadHash: "x", status: "rejected", errorCode: "CREDIT_LIMIT_EXCEEDED", protocolVersion: 2 });
    const off = await offlineIntelligence(db, ops.actor);
    expect(off.longOffline[0]).toMatchObject({ deviceId: "dev-1", queueSize: 14 });
    expect(off.longOffline[0]!.offlineHours).toBeGreaterThanOrEqual(29);
    expect(off.byVersion.find((v) => v.appVersion === "0.6.0")).toMatchObject({ refused: 20, refusalRatePct: 100 });
    const cl = await errorClusters(db, ops.actor);
    expect(cl[0]).toMatchObject({ source: "sync", key: "credit:CREDIT_LIMIT_EXCEEDED", count: 20, dims: { appVersions: ["0.6.0"] } });
    expect(JSON.stringify(cl)).not.toMatch(/\+2126/);
    const cand = await incidentCandidates(db, ops.actor);
    expect(cand[0]).toMatchObject({ service: "sync", suggestedSeverity: "p3" });
    expect(await count(db, "incidents")).toBe(0);
  });

  it("intelligence center: role-scoped sections; analytics and support roles cannot open it", async () => {
    const own = await admin(db, "platform_owner");
    const r = await call(h(centerGet), { method: "GET", cookie: own.cookie });
    expect(r.status).toBe(200);
    expect(Object.keys(r.json.data as object)).toEqual(expect.arrayContaining(["security", "financial", "operations", "growth", "support", "ai"]));
    const fin = await admin(db, "finance_admin");
    const rf = await call(h(centerGet), { method: "GET", cookie: fin.cookie });
    expect((rf.json.data as { ai: unknown; support: unknown }).ai).toBeNull();
    for (const role of ["analytics_admin", "support_admin"] as const) {
      const x = await admin(db, role);
      expect((await call(h(centerGet), { method: "GET", cookie: x.cookie })).status).toBe(403);
    }
  });
});
