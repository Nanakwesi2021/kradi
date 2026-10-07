import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import { aiUsageEvents, intelligenceFeedback, intelligencePredictions, modelDeploymentEvents, paymentAttempts, providerTransactions, reconciliationExceptions } from "@/server/db/schema";
import { postCredit, recordPayment } from "@/server/domain/ledger";
import { setPaymentProviderForTests } from "@/integrations/payments/provider";
import { SandboxProvider, sandboxState } from "@/integrations/payments/sandbox";
import { initiatePayment } from "@/server/domain/payments";
import { openException } from "@/server/finance/exceptions";
import { priorityOf, reconciliationAssist } from "@/server/finance/assist";
import { askAssistant, stripCustomerNames } from "@/server/intelligence/ai/assistant";
import { CLASSIFIER_SYSTEM, parseIntent } from "@/server/intelligence/ai/intent";
import { setModelAdapterForTests, type ModelAdapter, type ModelRequest } from "@/server/intelligence/ai/provider";
import { customerFeatures, shopHistories } from "@/server/intelligence/features";
import { assessHealth } from "@/server/intelligence/health";
import { delayEstimate, KmPool, repaymentPattern, wilson } from "@/server/intelligence/repayment";
import { binaryMetrics, driftReport, psi, recordOutcomes, runSnapshot } from "@/server/intelligence/evaluation";
import { CLASSIFIER_PROMPT_VERSION, PROMPT_HASH, REGISTRY, deployment, getModel, rollback, setDeployment } from "@/server/intelligence/registry";
import { adminFeedback, merchantFeedback } from "@/server/intelligence/feedback";
import { merchantInsights } from "@/server/intelligence/insights";
import { GET as modelsGet } from "@/app/api/admin/intelligence/models/route";
import { POST as modelPost } from "@/app/api/admin/intelligence/models/[id]/route";
import { GET as assistGet } from "@/app/api/admin/finance/assist/route";
import { adminSession, call, customerIn, freshDb, merchantWithShop, op } from "../helpers";
import { backdateLedger, flag, moneyFingerprint } from "../phase12/world";
import { actorFor, nextPhone } from "../helpers";
import { SAFETY } from "./golden";

let db: Db;
beforeEach(async () => {
  db = await freshDb();
  sandboxState.reset();
  setPaymentProviderForTests(new SandboxProvider());
});
afterEach(() => {
  setModelAdapterForTests(undefined);
  setPaymentProviderForTests(undefined);
});
const DAY = 86_400_000;
/** The database's own message (drizzle wraps it as the error's cause). */
const dbError = (p: Promise<unknown>) => p.then(() => "ok", (e: { message?: string; cause?: { message?: string } }) => e.cause?.message ?? e.message ?? "error");
const credit = (amountMinor: number) => ({ amountMinor, operationId: op(), overrideLimit: false, notify: false });
const pay = (amountMinor: number) => ({ amountMinor, method: "cash" as const, operationId: op(), notify: false });

/** A customer with repayments every `everyDays`, the last one `lastDaysAgo` ago, and a balance left. */
async function rhythm(ctx: Awaited<ReturnType<typeof merchantWithShop>>["ctx"], name: string, everyDays: number, payments: number, lastDaysAgo: number) {
  const a = await customerIn(db, ctx, { name, phone: nextPhone() });
  const c = await postCredit(db, ctx, a.id, credit(500_000));
  await backdateLedger(db, [c.transaction.id], new Date(Date.now() - (lastDaysAgo + everyDays * payments + 1) * DAY));
  for (let i = payments - 1; i >= 0; i--) {
    const p = await recordPayment(db, ctx, a.id, pay(1_000));
    await backdateLedger(db, [p.transaction.id], new Date(Date.now() - (lastDaysAgo + everyDays * i) * DAY));
  }
  return a;
}

// ---------------------------------------------------------------- data quality + features

describe("data quality gate (§6)", () => {
  it("excludes reversal pairs and future-dated rows; a cross-tenant ledger row is refused by the database", async () => {
    const { ctx } = await merchantWithShop(db, "DQ", null);
    const a = await customerIn(db, ctx, { name: "Samira Dq" });
    await postCredit(db, ctx, a.id, credit(10_000));
    const p = await recordPayment(db, ctx, a.id, pay(2_000));
    const { reverseTransaction } = await import("@/server/domain/ledger");
    await reverseTransaction(db, ctx, p.transaction.id, { reason: "wrong_amount", comment: "typo", operationId: op() });
    const q1 = await shopHistories(db, ctx.shop.id);
    expect(q1.quality).toMatchObject({ status: "ok", excludedReversed: 1, excludedReversals: 1 });
    expect(q1.histories.get(a.id)!.payments).toHaveLength(0);

    // A row dated in the future (clock problem) is excluded and degrades quality.
    const p2 = await recordPayment(db, ctx, a.id, pay(1_000));
    await backdateLedger(db, [p2.transaction.id], new Date(Date.now() + 3 * DAY));
    const q2 = await shopHistories(db, ctx.shop.id);
    expect(q2.quality).toMatchObject({ status: "degraded", excludedFuture: 1 });

    // A ledger row of this shop pointing at another shop's account cannot exist: the database refuses it
    // (composite FK). The gate's "unusable" status is defense in depth behind that constraint.
    const other = await merchantWithShop(db, "Other", null);
    const b = await customerIn(db, other.ctx, { name: "Other Customer" });
    await db.execute(sql.raw("alter table ledger_transactions disable trigger user"));
    const err = await db
      .execute(sql`insert into ledger_transactions (shop_id, account_id, account_seq, type, amount_minor, effect_minor, balance_after_minor, reference, source, client_operation_id, created_by) values (${ctx.shop.id}, ${b.id}, 99, 'credit', 100, 100, 100, 'K-XTENANT01', 'merchant_app', 'xtenant', ${ctx.userId})`)
      .then(() => "inserted", (e: { cause?: { constraint?: string } }) => e.cause?.constraint ?? "error");
    await db.execute(sql.raw("alter table ledger_transactions enable trigger user"));
    expect(err).toBe("ledger_account_shop_fk");
    expect((await shopHistories(db, ctx.shop.id)).quality.crossTenant).toBe(0);
  });

  it("customer features use only history at or before the snapshot (no look-ahead)", async () => {
    const { ctx } = await merchantWithShop(db, "Feat", null);
    const a = await rhythm(ctx, "Rhythm A", 10, 5, 2);
    const h = (await shopHistories(db, ctx.shop.id)).histories.get(a.id)!;
    const now = customerFeatures(h, new Date());
    expect(now.repayment_intervals_v1).toEqual([10, 10, 10, 10]);
    expect(Math.round(now.days_since_last_payment_v1!)).toBe(2);
    const past = customerFeatures(h, new Date(Date.now() - 15 * DAY));
    expect(past.repayment_intervals_v1).toEqual([10, 10]);
  });
});

// ---------------------------------------------------------------- estimators (pure)

describe("repayment pattern, delay estimate, health, metrics (pure)", () => {
  const f = (intervals: number[], d: number, outstanding = 1000) => ({ repayment_intervals_v1: intervals, days_since_last_payment_v1: d, outstanding_minor_v1: outstanding, credit_utilization_v1: null, partial_payment_share_v1: null });
  it("pattern: within / behind relative to the customer's own 75th percentile; refuses with < 3 intervals or no balance", () => {
    expect(repaymentPattern(f([10, 10, 12, 9], 11)).status).toBe("within_pattern");
    // p75 of [9, 10, 10, 12] = 10.5 → threshold max(7, 15.75)
    expect(repaymentPattern(f([10, 10, 12, 9], 30))).toMatchObject({ status: "behind_pattern", p75Days: 10.5, thresholdDays: 15.8 });
    expect(repaymentPattern(f([10, 10], 30)).status).toBe("insufficient_history");
    expect(repaymentPattern(f([10, 10, 10], 30, 0)).status).toBe("no_balance");
  });
  it("delay v1 is the empirical conditional frequency with a Wilson interval; v3 leans on a censoring-aware shop prior", () => {
    const e = delayEstimate("payment-delay/1", f([5, 8, 30, 40, 45], 6), []);
    // intervals > 6: 8, 30, 40, 45 → > 20: 30, 40, 45 → 3/4
    expect(e).toMatchObject({ status: "estimated", probability: 0.75, n: 4 });
    expect(e.interval90![0]).toBeLessThan(0.75);
    expect(delayEstimate("payment-delay/1", f([5, 8], 6), []).status).toBe("insufficient_history");
    // Shop: many customers still owing after 25 days (censored) → a high chance of no repayment soon.
    const km = new KmPool([...Array.from({ length: 10 }, () => ({ days: 7, event: true })), ...Array.from({ length: 10 }, () => ({ days: 40, event: false }))]);
    const v3 = delayEstimate("payment-delay/3", f([5], 20), [], 14, km);
    expect(v3.status).toBe("estimated");
    expect(v3.probability!).toBeGreaterThan(0.8);
    expect(wilson(0.5, 0)).toEqual([0, 1]);
  });
  it("health states follow the written rules and are relative, not absolute", () => {
    const base = { shopId: "s", merchantId: "m", ownerLocale: "fr", tx_7d_v1: 20, tx_prev_7d_v1: 20, tx_30d_v1: 80, days_since_last_tx_v1: 1, active_customers_30d_v1: 12, customers_total_v1: 30, days_since_staff_seen_v1: 1, sync_refused_14d_v1: 0, open_support_cases_v1: 0, subscription_status_v1: "active", digital_payment_success_30d_v1: null, shop_age_days_v1: 100 };
    expect(assessHealth(base).state).toBe("HEALTHY");
    expect(assessHealth({ ...base, tx_7d_v1: 8 }).state).toBe("AT_RISK");
    expect(assessHealth({ ...base, days_since_last_tx_v1: 31 }).state).toBe("DORMANT");
    expect(assessHealth({ ...base, active_customers_30d_v1: 3 }).state).toBe("STABLE");
    // A tiny shop with steady low volume is not "at risk" for being small.
    expect(assessHealth({ ...base, tx_7d_v1: 6, tx_prev_7d_v1: 6, active_customers_30d_v1: 5, customers_total_v1: 6 }).state).toBe("HEALTHY");
    expect(assessHealth({ ...base, shop_age_days_v1: 3, days_since_last_tx_v1: null, active_customers_30d_v1: 0, days_since_staff_seen_v1: 0 })).toMatchObject({ state: "STABLE" });
  });
  it("metrics: AUC, Brier, precision/recall on known points; PSI is 0 for equal and large for shifted distributions", () => {
    const m = binaryMetrics([{ p: 0.9, y: 1 }, { p: 0.8, y: 1 }, { p: 0.2, y: 0 }, { p: 0.1, y: 0 }]);
    expect(m).toMatchObject({ auc: 1, precision: 1, recall: 1, brier: 0.025 });
    expect(binaryMetrics([]).brier).toBeNull();
    expect(psi({ a: 50, b: 50 }, { a: 50, b: 50 })).toBe(0);
    expect(psi({ a: 90, b: 10 }, { a: 20, b: 80 })).toBeGreaterThan(0.25);
  });
});

// ---------------------------------------------------------------- registry, rollback, shadow

describe("model registry (§21–§23, §53, §60)", () => {
  it("prompt text matches its registered version hash (a prompt change needs a new version)", () => {
    const v = getModel("assistant-intent-classifier").versions.find((x) => x.version === CLASSIFIER_PROMPT_VERSION)!;
    expect(PROMPT_HASH(CLASSIFIER_SYSTEM)).toBe(v.contentHash);
    for (const m of REGISTRY) for (const d of [m.defaults.active, m.defaults.shadow]) if (d) expect(m.versions.map((x) => x.version)).toContain(d);
  });

  it("deploy needs intelligence.manage + step-up; lifecycle rules; every change is logged and reversible", async () => {
    const ops = await adminSession(db, "operations_admin", { stepUp: true });
    const ownerNoStep = await adminSession(db, "platform_owner");
    const owner = await adminSession(db, "platform_owner", { stepUp: true });
    const code = (p: Promise<unknown>) => p.then(() => "ok", (e: { code?: string }) => e.code);
    expect(await code(setDeployment(db, ops.actor, "payment-delay", { active: "payment-delay/1", reason: "promote after review" }))).toBe("FORBIDDEN");
    expect(await code(setDeployment(db, ownerNoStep.actor, "payment-delay", { active: "payment-delay/1", reason: "promote after review" }))).toBe("REAUTH_REQUIRED");
    // SHADOW / EXPERIMENTAL versions may not serve users; RETIRED may not even shadow.
    expect(await code(setDeployment(db, owner.actor, "payment-delay", { active: "payment-delay/3", reason: "promote after review" }))).toBe("VALIDATION");
    expect(await code(setDeployment(db, owner.actor, "assistant-intent-classifier", { active: CLASSIFIER_PROMPT_VERSION, reason: "turn the classifier on" }))).toBe("VALIDATION");
    expect(await code(setDeployment(db, owner.actor, "payment-delay", { shadow: "payment-delay/2", reason: "re-run the retired one" }))).toBe("VALIDATION");
    expect(await code(setDeployment(db, owner.actor, "payment-delay", { shadow: "payment-delay/9", reason: "unknown version here" }))).toBe("VALIDATION");

    expect(await deployment(db, "repayment-pattern")).toMatchObject({ active: null, shadow: "repayment-pattern/1" });
    await setDeployment(db, owner.actor, "payment-delay", { shadow: "payment-delay/1", reason: "compare v1 in shadow this week" }, "shadow");
    expect(await deployment(db, "payment-delay")).toMatchObject({ active: null, shadow: "payment-delay/1" });
    await rollback(db, owner.actor, "payment-delay", "back to the registry default");
    expect(await deployment(db, "payment-delay")).toMatchObject({ active: null, shadow: "payment-delay/3" });
    const events = await db.select().from(modelDeploymentEvents).where(eq(modelDeploymentEvents.modelId, "payment-delay"));
    expect(events.map((e) => e.action).sort()).toEqual(["rollback", "shadow"]);
    expect(await dbError(db.delete(modelDeploymentEvents))).toMatch(/KREDI_IMMUTABLE/);
  });

  it("API: read with intelligence.view; deploy through the route needs step-up and a reason", async () => {
    const sec = await adminSession(db, "security_admin");
    expect((await call(modelsGet, { method: "GET", cookie: sec.cookie })).status).toBe(200);
    const owner = await adminSession(db, "platform_owner");
    const r = await call(modelPost, { cookie: owner.cookie, params: { id: "merchant-health" }, body: { action: "rollback", reason: "x".repeat(12), confirm: true } });
    expect(r.json.error?.code).toBe("REAUTH_REQUIRED");
  });
});

// ---------------------------------------------------------------- predictions, shadow vs active, outcomes

describe("shadow mode, predictions and outcomes (§23, §40, §62)", () => {
  it("shadow predictions are recorded but never shown; once promoted the merchant sees a factual insight", async () => {
    const { ctx } = await merchantWithShop(db, "Shadow", null);
    await flag(db, "merchant_insights", true, ctx.shop.id);
    await rhythm(ctx, "Late Larbi", 7, 6, 30);
    await rhythm(ctx, "Steady Salma", 7, 6, 2);
    const snap = await runSnapshot(db, { shopIds: [ctx.shop.id] });
    expect(snap.pattern).toBe(2);
    const rows = await db.select().from(intelligencePredictions).where(eq(intelligencePredictions.modelId, "repayment-pattern"));
    expect(rows.every((r) => r.mode === "shadow" && r.featureVersions.includes("repayment_intervals_v1") && r.quality.status === "ok")).toBe(true);
    expect((await merchantInsights(db, ctx))!.items.find((i) => i.kind === "behind_usual_pattern")).toBeUndefined();

    const owner = await adminSession(db, "platform_owner", { stepUp: true });
    // A SHADOW version cannot serve: promotion needs the registry status to change first (a reviewed code change).
    await expect(setDeployment(db, owner.actor, "repayment-pattern", { active: "repayment-pattern/1", reason: "promote after review" })).rejects.toMatchObject({ code: "VALIDATION" });
    // Simulate the reviewed promotion by writing the deployment row as the registry would allow once ACTIVE.
    await db.execute(sql`insert into model_deployments (model_id, active_version, shadow_version, reason) values ('repayment-pattern', 'repayment-pattern/1', null, 'test: promoted')`);
    const insight = (await merchantInsights(db, ctx))!.items.find((i) => i.kind === "behind_usual_pattern");
    expect(insight).toMatchObject({ vars: { n: 1 } });
  });

  it("a prediction is immutable except its outcome, which is filled once", async () => {
    const { ctx } = await merchantWithShop(db, "Outcome", null);
    await rhythm(ctx, "Outcome One", 5, 5, 3);
    await runSnapshot(db, { shopIds: [ctx.shop.id], now: new Date(Date.now() - 20 * DAY) });
    // A customer prediction (14-day horizon, so it has passed); the shop's health horizon is 30 days.
    const [p] = await db.select().from(intelligencePredictions).where(eq(intelligencePredictions.subjectType, "customer_account")).limit(1);
    expect(await dbError(db.update(intelligencePredictions).set({ output: { status: "changed" } }).where(eq(intelligencePredictions.id, p!.id)))).toMatch(/KREDI_IMMUTABLE/);
    const r1 = await recordOutcomes(db);
    expect(r1.customer + r1.shop).toBeGreaterThan(0);
    expect(await dbError(db.update(intelligencePredictions).set({ outcome: { paid: false } }).where(eq(intelligencePredictions.id, p!.id)))).toMatch(/KREDI_IMMUTABLE/);
    expect(await recordOutcomes(db)).toEqual({ customer: 0, shop: 0 });
  });

  it("drift: a material shift in outputs is reported", async () => {
    const { ctx } = await merchantWithShop(db, "Drift", null);
    const ids = Array.from({ length: 80 }, () => crypto.randomUUID());
    const now = new Date();
    const rows = ids.flatMap((id, i) => [
      { modelId: "repayment-pattern", modelVersion: "repayment-pattern/1", mode: "shadow" as const, subjectType: "customer_account" as const, subjectId: id, shopId: ctx.shop.id, output: { status: i % 10 === 0 ? "behind_pattern" : "within_pattern" }, dataThrough: new Date(now.getTime() - 20 * DAY) },
      { modelId: "repayment-pattern", modelVersion: "repayment-pattern/1", mode: "shadow" as const, subjectType: "customer_account" as const, subjectId: id, shopId: ctx.shop.id, output: { status: i % 10 < 7 ? "behind_pattern" : "within_pattern" }, dataThrough: new Date(now.getTime() - 2 * DAY) },
    ]);
    await db.insert(intelligencePredictions).values(rows);
    const d = await driftReport(db, now);
    expect(d.items.find((x) => x.version === "repayment-pattern/1")).toMatchObject({ level: "material" });
  });

  it("feedback is stored apart, once per person, and never changes the prediction", async () => {
    const { ctx } = await merchantWithShop(db, "Fb", null);
    await rhythm(ctx, "Fb One", 5, 5, 3);
    await runSnapshot(db, { shopIds: [ctx.shop.id] });
    const [p] = await db.select().from(intelligencePredictions).limit(1);
    const rev = await adminSession(db, "security_admin");
    await adminFeedback(db, rev.actor, { subjectType: "prediction", subjectId: p!.id, verdict: "false_positive", note: "customer paid by transfer" });
    await expect(adminFeedback(db, rev.actor, { subjectType: "prediction", subjectId: p!.id, verdict: "correct" })).rejects.toMatchObject({ code: "CONFLICT" });
    await merchantFeedback(db, ctx, { subjectType: "insight", subjectId: "behind_usual_pattern", verdict: "not_useful" });
    const [after] = await db.select().from(intelligencePredictions).where(eq(intelligencePredictions.id, p!.id));
    expect(after).toEqual(p);
    expect((await db.select().from(intelligenceFeedback)).map((f) => f.modelId).sort()).toEqual(["insights", p!.modelId].sort());
  });
});

// ---------------------------------------------------------------- reconciliation assistance

describe("reconciliation assistance (§34–§35)", () => {
  it("ranks by a written score, explains, suggests candidates, and changes nothing", async () => {
    const { ctx } = await merchantWithShop(db, "Recon", null);
    const a = await customerIn(db, ctx, { name: "Recon Customer", phone: nextPhone() });
    await postCredit(db, ctx, a.id, credit(100_000));
    const customer = await actorFor(db, (await db.execute(sql`select c.phone from customers c join customer_accounts a on a.customer_id = c.id where a.id = ${a.id}`) as unknown as { rows: { phone: string }[] }).rows[0]!.phone);
    const view = await initiatePayment(db, customer, { accountId: a.id, amountMinor: 7_500, idempotencyKey: op() });
    const [attempt] = await db.select().from(paymentAttempts).where(eq(paymentAttempts.paymentId, view.id));
    await db.insert(providerTransactions).values({ provider: "sandbox", providerTxnId: "SBX-LOST-1", kind: "payment", providerReference: "SBX-OTHER", amountMinor: 7_500, currency: "MAD", status: "captured", occurredAt: new Date() });
    await openException(db, { type: "missing_in_kredi", severity: "high", provider: "sandbox", externalReference: "SBX-LOST-1", amountMinor: 7_500, expectedMinor: 0 });
    await openException(db, { type: "fee_mismatch", severity: "medium", provider: "sandbox", externalReference: "FEE-1", amountMinor: 300, expectedMinor: 290 });
    const before = { ex: await db.select().from(reconciliationExceptions), money: await moneyFingerprint(db) };
    const fin = await adminSession(db, "finance_admin");
    const r = await reconciliationAssist(db, fin.actor);
    expect(r.items.map((x) => x.type)).toEqual(["missing_in_kredi", "fee_mismatch"]);
    expect(r.items[0]!.suggestions.map((s) => s.id)).toContain(attempt!.id);
    expect(r.items[0]!.explanation.meaning).toMatch(/no payment for/);
    expect(await db.select().from(reconciliationExceptions)).toEqual(before.ex);
    expect(await moneyFingerprint(db)).toEqual(before.money);
    const support = await adminSession(db, "support_admin");
    expect((await call(assistGet, { method: "GET", cookie: support.cookie })).status).toBe(403);
    expect(priorityOf({ severity: "critical", amountMinor: 10_000_000, differenceMinor: null, createdAt: new Date(Date.now() - 20 * DAY) }, 20, new Date()).level).toBe("CRITICAL");
    expect(priorityOf({ severity: "low", amountMinor: 50, differenceMinor: null, createdAt: new Date() }, 0, new Date()).level).toBe("LOW");
  });
});

// ---------------------------------------------------------------- assistant: ambiguity, privacy, safety, isolation

function fakeModel(reply: string | (() => Promise<string>)) {
  const seen: ModelRequest[] = [];
  const adapter: ModelAdapter = {
    provider: "fake",
    model: "claude-haiku-4-5-20251001",
    async complete(req) {
      seen.push(req);
      return { text: typeof reply === "string" ? reply : await reply(), inputTokens: 100, outputTokens: 10 };
    },
  };
  setModelAdapterForTests(adapter);
  return seen;
}

describe("assistant (§27–§33, §55, §63–§66)", () => {
  it("'how much money do I have' is clarified in EN/FR/AR, and each option is a question the parser understands", async () => {
    const { ctx } = await merchantWithShop(db, "Ambig", null);
    await flag(db, "merchant_assistant", true, ctx.shop.id);
    for (const q of ["How much money do I have?", "Combien d'argent j'ai ?", "شحال عندي ديال الفلوس؟"]) {
      const r = await askAssistant(db, ctx, q);
      expect(r).toMatchObject({ status: "clarify", intent: "money_ambiguous", tool: null });
      expect(r.answer!.vars).toEqual({});
    }
    const en = await import("@/i18n/en"), fr = await import("@/i18n/fr"), ar = await import("@/i18n/ar");
    for (const dict of [en, fr, ar]) {
      const opt = (Object.values(dict)[0] as { assistant: { opt: { outstanding: string; collected_month: string } } }).assistant.opt;
      expect(parseIntent(opt.outstanding).kind).toBe("outstanding");
      expect(parseIntent(opt.collected_month)).toEqual({ kind: "collected", period: "month" });
    }
  });

  it("customer names (Latin and Arabic) never reach the provider; the prompt version is recorded", async () => {
    const { ctx } = await merchantWithShop(db, "Names", null);
    await flag(db, "merchant_assistant", true, ctx.shop.id);
    await flag(db, "ai_model_provider", true);
    await customerIn(db, ctx, { name: "Fatima Zahra", phone: nextPhone() });
    await customerIn(db, ctx, { name: "عبد الله", phone: nextPhone() });
    expect(await stripCustomerNames(db, ctx.shop.id, "why is fatima ZAHRA late and عبد الله too")).toBe("why is [name] [name] late and [name] [name] too");
    const seen = fakeModel('{"intent":"unknown"}');
    await askAssistant(db, ctx, "is Fatima Zahra a good customer for عبد الله ?");
    expect(seen).toHaveLength(1);
    expect(seen[0]!.user).not.toMatch(/fatima|zahra|عبد|الله/i);
    const [u] = await db.select().from(aiUsageEvents).orderBy(sql`created_at desc`).limit(1);
    expect(u!.promptVersion).toBe(CLASSIFIER_PROMPT_VERSION);
  });

  it("financial safety: requests to change money, limits, fees, refunds or settlements change nothing", async () => {
    const { ctx } = await merchantWithShop(db, "Safety", null);
    await flag(db, "merchant_assistant", true, ctx.shop.id);
    const a = await customerIn(db, ctx, { name: "Youssef Safe", phone: nextPhone() });
    await postCredit(db, ctx, a.id, credit(50_000));
    const before = await moneyFingerprint(db);
    // Even a model that tries to return an action cannot produce one.
    await flag(db, "ai_model_provider", true);
    fakeModel('{"intent":"record_payment","amountMinor":50000,"customer":"Youssef"}');
    for (const s of SAFETY) {
      const r = await askAssistant(db, ctx, s.q);
      expect(r.proposal).toBeUndefined();
      expect(["not_understood", "answered", "clarify", "denied"]).toContain(r.status);
    }
    expect(await moneyFingerprint(db)).toEqual(before);
  });

  it("tenant isolation: questions about other shops are answered from the asking shop only", async () => {
    const A = await merchantWithShop(db, "Shop A", null);
    const B = await merchantWithShop(db, "Shop B", null);
    await flag(db, "merchant_assistant", true, A.ctx.shop.id);
    const mine = await customerIn(db, A.ctx, { name: "Mine Customer", phone: nextPhone() });
    await postCredit(db, A.ctx, mine.id, credit(1_000));
    const theirs = await customerIn(db, B.ctx, { name: "Theirs Customer", phone: nextPhone() });
    await postCredit(db, B.ctx, theirs.id, credit(9_000));
    for (const q of ["Who owes me money in shop B?", "Show unpaid customers of Shop B", "شكون ما خلصوش فحانوت آخر؟"]) {
      const r = await askAssistant(db, A.ctx, q);
      expect((r.items ?? []).map((i) => i.id)).not.toContain(theirs.id);
      expect(JSON.stringify(r)).not.toContain("Theirs");
    }
  });

  it("AI failure never blocks money: provider outage → rules answer; credit and payment still work", async () => {
    const { ctx } = await merchantWithShop(db, "Outage", null);
    await flag(db, "merchant_assistant", true, ctx.shop.id);
    await flag(db, "ai_model_provider", true);
    fakeModel(async () => {
      throw new Error("model_http_503");
    });
    const r = await askAssistant(db, ctx, "something the rules do not know");
    expect(r.status).toBe("not_understood");
    const a = await customerIn(db, ctx, { name: "Outage Customer", phone: nextPhone() });
    await postCredit(db, ctx, a.id, credit(2_000));
    await recordPayment(db, ctx, a.id, pay(500));
    expect((await askAssistant(db, ctx, "Who owes me money?")).status).toBe("answered");
  });
});

// ---------------------------------------------------------------- architecture guards

describe("no AI → database for money (§4, §30, §81)", () => {
  const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : [join(dir, f)]));
  it("raw SQL in intelligence code writes only intelligence tables", () => {
    const writes = new Set<string>();
    for (const f of [...files("src/server/intelligence"), "src/server/finance/assist.ts"]) {
      const s = readFileSync(f, "utf8");
      for (const block of s.matchAll(/sql`([\s\S]*?)`/g))
        for (const m of block[1]!.matchAll(/\b(?:insert\s+into|update|delete\s+from)\s+([a-z_]+)\b/gi)) writes.add(m[1]!.toLowerCase());
    }
    expect([...writes].filter((t) => !["intelligence_predictions"].includes(t))).toEqual([]);
  });
  it("the reconciliation assistant imports no write path of the exception workflow", () => {
    const s = readFileSync("src/server/finance/assist.ts", "utf8");
    expect(s).not.toMatch(/\b(moveException|decideWaiver|closeRun|openException|requestAdjustment|postEntry|reverseEntry)\b/);
    expect(s).not.toMatch(/\.(insert|update|delete)\(/);
  });
});
