import "server-only";
import { and, eq, gte, inArray, isNull, lte, sql } from "drizzle-orm";
import type { Db, Executor } from "../db/client";
import { intelligencePredictions, merchants, shops, users } from "../db/schema";
import type { Actor } from "../auth/context";
import { requireAdminPermission } from "../admin/core";
import { log } from "../log";
import { customerFeatures, featureKeys, shopHistories, type CustomerHistory } from "./features";
import { assessShops } from "./health";
import { DELAY_VERSIONS, delayEstimate, HORIZON_DAYS, PATTERN_VERSION, repaymentPattern, type DelayVersion, type PoolObs, KmPool } from "./repayment";
import { deployment } from "./registry";

/**
 * Predictions, outcomes, evaluation, shadow comparison, drift and fairness
 * (Phase 18 §23–§26, §40, §61–§62). Predictions are PREDICTED data in their
 * own table: nothing reads them as financial truth, and nothing acts on them.
 */
const DAY = 86_400_000;
const dayStart = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

type Row = typeof intelligencePredictions.$inferInsert;

async function insertRows(db: Executor, rows: Row[]) {
  let n = 0;
  for (let i = 0; i < rows.length; i += 500) {
    const r = await db.insert(intelligencePredictions).values(rows.slice(i, i + 500)).onConflictDoNothing().returning({ id: intelligencePredictions.id });
    n += r.length;
  }
  return n;
}

/** Versions to run for a model now: the active one (mode active) and the shadow one (mode shadow). */
async function modes(db: Executor, modelId: string): Promise<{ version: string; mode: "active" | "shadow" }[]> {
  const d = await deployment(db, modelId);
  return [...(d.active ? [{ version: d.active, mode: "active" as const }] : []), ...(d.shadow ? [{ version: d.shadow, mode: "shadow" as const }] : [])];
}

/**
 * Daily snapshot (intelligence job). Idempotent per (model, version, subject,
 * day). Health for every shop; repayment pattern and delay estimates for
 * every account with an outstanding balance. A shop whose data quality is
 * "unusable" gets no customer predictions (its quality is logged instead).
 */
export async function runSnapshot(db: Db, opts: { now?: Date; shopIds?: string[]; maxAccountsPerShop?: number } = {}) {
  const now = opts.now ?? new Date();
  const through = dayStart(now);
  const out = { health: 0, pattern: 0, delay: 0, skippedShops: 0 };
  const healthModes = await modes(db, "merchant-health");
  const assessments = healthModes.length ? await assessShops(db, { now, ...(opts.shopIds ? { shopIds: opts.shopIds } : {}) }) : [];
  out.health = await insertRows(
    db,
    healthModes.flatMap((m) =>
      // Only versions this code implements produce predictions (one today).
      (m.version === "merchant-health/1" ? assessments : []).map((a) => ({ modelId: "merchant-health", modelVersion: m.version, mode: m.mode, subjectType: "shop" as const, subjectId: a.shopId, shopId: a.shopId, output: { state: a.state, signals: a.signals }, features: a.features as unknown as Record<string, unknown>, featureVersions: featureKeys("shop"), dataThrough: through, horizonAt: new Date(through.getTime() + 30 * DAY) })),
    ),
  );

  const patternModes = await modes(db, "repayment-pattern");
  const delayModes = await modes(db, "payment-delay");
  if (!patternModes.length && !delayModes.length) return out;
  const shopIds = opts.shopIds ?? (await db.select({ id: shops.id }).from(shops).innerJoin(merchants, eq(merchants.id, shops.merchantId)).where(inArray(merchants.status, ["active", "restricted"]))).map((s) => s.id);
  for (const shopId of shopIds) {
    const { histories, quality } = await shopHistories(db, shopId, { now });
    if (quality.status === "unusable") {
      out.skippedShops++;
      log.warn("intelligence.data_quality_unusable", { shopId, quality });
      continue;
    }
    const pool = poolIntervals(histories, now);
    const km = new KmPool(poolObservations(histories, now));
    const rows: Row[] = [];
    let accounts = 0;
    for (const h of histories.values()) {
      const f = customerFeatures(h, now);
      if (f.outstanding_minor_v1 <= 0 || f.days_since_last_payment_v1 === null) continue;
      if (++accounts > (opts.maxAccountsPerShop ?? 5_000)) break;
      const common = { subjectType: "customer_account" as const, subjectId: h.accountId, shopId, features: f as unknown as Record<string, unknown>, featureVersions: featureKeys("customer_account"), quality: quality as unknown as Record<string, unknown>, dataThrough: through, horizonAt: new Date(through.getTime() + HORIZON_DAYS * DAY) };
      for (const m of patternModes) if (m.version === PATTERN_VERSION) rows.push({ ...common, modelId: "repayment-pattern", modelVersion: m.version, mode: m.mode, output: repaymentPattern(f) as unknown as Record<string, unknown> });
      for (const m of delayModes) {
        if (!(DELAY_VERSIONS as readonly string[]).includes(m.version)) continue;
        const e = delayEstimate(m.version as DelayVersion, f, pool, HORIZON_DAYS, km);
        if (e.status === "estimated") rows.push({ ...common, modelId: "payment-delay", modelVersion: m.version, mode: m.mode, output: e as unknown as Record<string, unknown> });
      }
    }
    out.pattern += await insertRows(db, rows.filter((r) => r.modelId === "repayment-pattern"));
    out.delay += await insertRows(db, rows.filter((r) => r.modelId === "payment-delay"));
  }
  return out;
}

/** True when today's merchant-health snapshot exists (the job then skips the snapshot step). */
export async function snapshotDoneToday(db: Executor, now = new Date()) {
  const [r] = await db.select({ id: intelligencePredictions.id }).from(intelligencePredictions).where(and(eq(intelligencePredictions.modelId, "merchant-health"), eq(intelligencePredictions.dataThrough, dayStart(now)))).limit(1);
  return Boolean(r);
}

/** All repayment intervals in the shop up to `at` (the v2 prior). */
export function poolIntervals(histories: Map<string, CustomerHistory>, at: Date): number[] {
  const pool: number[] = [];
  for (const h of histories.values()) pool.push(...customerFeatures(h, at).repayment_intervals_v1);
  return pool;
}

/** The v3 prior's input: completed intervals (events) + open gaps of customers who still owe (censored), up to `at`. */
export function poolObservations(histories: Map<string, CustomerHistory>, at: Date): PoolObs[] {
  const obs: PoolObs[] = [];
  for (const h of histories.values()) {
    const f = customerFeatures(h, at);
    for (const i of f.repayment_intervals_v1) obs.push({ days: i, event: true });
    if (f.outstanding_minor_v1 > 0 && f.days_since_last_payment_v1 !== null && h.payments.some((p) => p.at.getTime() <= at.getTime())) obs.push({ days: f.days_since_last_payment_v1, event: false });
  }
  return obs;
}

/**
 * Outcomes for predictions whose horizon has passed (intelligence job). One
 * set-based UPDATE per subject type; the DB trigger allows the outcome once.
 *   customer_account: paid = a non-reversed repayment in (data_through, horizon_at]
 *   shop:             active = any credit/repayment in (data_through, horizon_at]
 */
export async function recordOutcomes(db: Db, now = new Date()) {
  const nowIso = now.toISOString();
  const a = (await db.execute(sql`
    update intelligence_predictions p
       set outcome = jsonb_build_object('paid', exists (
             select 1 from ledger_transactions l
              where l.account_id = p.subject_id and l.type = 'payment' and l.reverses_transaction_id is null
                and l.created_at > p.data_through and l.created_at <= p.horizon_at
                and not exists (select 1 from ledger_transactions r where r.reverses_transaction_id = l.id))),
           outcome_at = ${nowIso}::timestamptz
     where p.id in (select id from intelligence_predictions where outcome is null and subject_type = 'customer_account' and horizon_at <= ${nowIso}::timestamptz limit 20000)
    returning p.id`)) as unknown as { rows: unknown[] };
  const s = (await db.execute(sql`
    update intelligence_predictions p
       set outcome = (select jsonb_build_object('active', count(*) > 0, 'tx', count(*)) from ledger_transactions l
                       where l.shop_id = p.subject_id and l.type in ('credit','payment') and l.reverses_transaction_id is null
                         and l.created_at > p.data_through and l.created_at <= p.horizon_at),
           outcome_at = ${nowIso}::timestamptz
     where p.id in (select id from intelligence_predictions where outcome is null and subject_type = 'shop' and horizon_at <= ${nowIso}::timestamptz limit 20000)
    returning p.id`)) as unknown as { rows: unknown[] };
  return { customer: a.rows.length, shop: s.rows.length };
}

// ---------------------------------------------------------------- metrics

export interface BinaryMetrics {
  n: number;
  positives: number;
  baseRate: number | null;
  brier: number | null;
  auc: number | null;
  threshold: number;
  precision: number | null;
  recall: number | null;
  f1: number | null;
  falsePositiveRate: number | null;
  calibration: { bin: string; n: number; meanPredicted: number; observed: number }[];
}

const r3 = (x: number) => Math.round(x * 1000) / 1000;

/** Metrics for probability predictions p against outcomes y (1 = the predicted event happened). */
export function binaryMetrics(points: { p: number; y: 0 | 1 }[], threshold = 0.5): BinaryMetrics {
  const n = points.length;
  const pos = points.filter((x) => x.y === 1).length;
  const empty = { n, positives: pos, baseRate: null, brier: null, auc: null, threshold, precision: null, recall: null, f1: null, falsePositiveRate: null, calibration: [] };
  if (!n) return empty;
  const brier = points.reduce((s, x) => s + (x.p - x.y) ** 2, 0) / n;
  // AUC via ranks (Mann–Whitney U), ties averaged.
  let auc: number | null = null;
  if (pos > 0 && pos < n) {
    const sorted = points.map((x, i) => ({ ...x, i })).sort((a, b) => a.p - b.p);
    const ranks = new Array<number>(n);
    for (let i = 0; i < n; ) {
      let j = i;
      while (j + 1 < n && sorted[j + 1]!.p === sorted[i]!.p) j++;
      for (let k = i; k <= j; k++) ranks[k] = (i + j) / 2 + 1;
      i = j + 1;
    }
    const sumPos = sorted.reduce((s, x, k) => s + (x.y === 1 ? ranks[k]! : 0), 0);
    auc = (sumPos - (pos * (pos + 1)) / 2) / (pos * (n - pos));
  }
  const tp = points.filter((x) => x.p >= threshold && x.y === 1).length;
  const fp = points.filter((x) => x.p >= threshold && x.y === 0).length;
  const precision = tp + fp ? tp / (tp + fp) : null;
  const recall = pos ? tp / pos : null;
  const f1 = precision !== null && recall !== null && precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : null;
  const neg = n - pos;
  const calibration = [0, 0.2, 0.4, 0.6, 0.8].map((lo) => {
    const hi = lo + 0.2;
    const inBin = points.filter((x) => x.p >= lo && (hi >= 1 ? x.p <= 1 : x.p < hi));
    return { bin: `${lo.toFixed(1)}–${hi.toFixed(1)}`, n: inBin.length, meanPredicted: inBin.length ? r3(inBin.reduce((s, x) => s + x.p, 0) / inBin.length) : 0, observed: inBin.length ? r3(inBin.filter((x) => x.y === 1).length / inBin.length) : 0 };
  });
  return { n, positives: pos, baseRate: r3(pos / n), brier: r3(brier), auc: auc === null ? null : r3(auc), threshold, precision: precision === null ? null : r3(precision), recall: recall === null ? null : r3(recall), f1: f1 === null ? null : r3(f1), falsePositiveRate: neg ? r3(fp / neg) : null, calibration };
}

/**
 * Backtest on ledger history (no stored predictions needed): every `stepDays`
 * between `from` and `to − horizon`, each account with an outstanding balance
 * and ≥ 1 past repayment gets a prediction using ONLY history up to that
 * snapshot; the outcome is whether a repayment arrived within the horizon.
 */
export function backtest(histories: Map<string, CustomerHistory>, opts: { from: Date; to: Date; stepDays?: number; horizonDays?: number }) {
  const h = opts.horizonDays ?? HORIZON_DAYS;
  const step = (opts.stepDays ?? 7) * DAY;
  const delay = Object.fromEntries(DELAY_VERSIONS.map((v) => [v, [] as { p: number; y: 0 | 1 }[]])) as Record<DelayVersion, { p: number; y: 0 | 1 }[]>;
  const coverage = Object.fromEntries(DELAY_VERSIONS.map((v) => [v, { eligible: 0, estimated: 0 }])) as Record<DelayVersion, { eligible: number; estimated: number }>;
  const pattern: { behind: boolean; late: boolean }[] = [];
  for (let t = opts.from.getTime(); t + h * DAY <= opts.to.getTime(); t += step) {
    const at = new Date(t);
    const pool = poolIntervals(histories, at);
    const km = new KmPool(poolObservations(histories, at));
    for (const hist of histories.values()) {
      const f = customerFeatures(hist, at);
      if (f.outstanding_minor_v1 <= 0 || f.days_since_last_payment_v1 === null || !hist.payments.some((p) => p.at.getTime() <= t)) continue;
      const late: 0 | 1 = hist.payments.some((p) => p.at.getTime() > t && p.at.getTime() <= t + h * DAY) ? 0 : 1;
      for (const v of DELAY_VERSIONS) {
        coverage[v].eligible++;
        const e = delayEstimate(v, f, pool, h, km);
        if (e.status === "estimated" && e.probability !== null) {
          coverage[v].estimated++;
          delay[v].push({ p: e.probability, y: late });
        }
      }
      const pt = repaymentPattern(f);
      if (pt.status === "behind_pattern" || pt.status === "within_pattern") pattern.push({ behind: pt.status === "behind_pattern", late: late === 1 });
    }
  }
  const tp = pattern.filter((x) => x.behind && x.late).length;
  const fp = pattern.filter((x) => x.behind && !x.late).length;
  const lateN = pattern.filter((x) => x.late).length;
  return {
    horizonDays: h,
    delay: Object.fromEntries(DELAY_VERSIONS.map((v) => [v, { ...binaryMetrics(delay[v]), coverage: coverage[v].eligible ? r3(coverage[v].estimated / coverage[v].eligible) : null }])) as Record<DelayVersion, BinaryMetrics & { coverage: number | null }>,
    pattern: { version: PATTERN_VERSION, n: pattern.length, flagged: tp + fp, precision: tp + fp ? r3(tp / (tp + fp)) : null, recall: lateN ? r3(tp / lateN) : null, baseRate: pattern.length ? r3(lateN / pattern.length) : null },
  };
}

/** Evaluation from stored predictions with outcomes, per version (shadow and active side by side, same subjects and days). */
export async function storedEvaluation(db: Executor, modelId: "payment-delay" | "repayment-pattern" | "merchant-health", opts: { since?: Date } = {}) {
  const since = opts.since ?? new Date(Date.now() - 90 * DAY);
  const rows = await db
    .select({ version: intelligencePredictions.modelVersion, mode: intelligencePredictions.mode, subjectId: intelligencePredictions.subjectId, dataThrough: intelligencePredictions.dataThrough, output: intelligencePredictions.output, outcome: intelligencePredictions.outcome })
    .from(intelligencePredictions)
    .where(and(eq(intelligencePredictions.modelId, modelId), gte(intelligencePredictions.dataThrough, since), sql`${intelligencePredictions.outcome} is not null`))
    .limit(200_000);
  const byVersion = new Map<string, typeof rows>();
  for (const r of rows) byVersion.set(r.version, [...(byVersion.get(r.version) ?? []), r]);
  const result: Record<string, unknown> = {};
  for (const [v, rs] of byVersion) {
    if (modelId === "payment-delay") result[v] = binaryMetrics(rs.map((r) => ({ p: Number((r.output as { probability: number }).probability), y: (r.outcome as { paid: boolean }).paid ? 0 : 1 })));
    else if (modelId === "repayment-pattern") {
      const pts = rs.filter((r) => ["behind_pattern", "within_pattern"].includes((r.output as { status: string }).status)).map((r) => ({ p: (r.output as { status: string }).status === "behind_pattern" ? 1 : 0, y: ((r.outcome as { paid: boolean }).paid ? 0 : 1) as 0 | 1 }));
      result[v] = binaryMetrics(pts);
    } else {
      const pts = rs.map((r) => ({ p: ["AT_RISK", "DORMANT"].includes((r.output as { state: string }).state) ? 1 : 0, y: ((r.outcome as { active: boolean }).active ? 0 : 1) as 0 | 1 }));
      result[v] = binaryMetrics(pts);
    }
  }
  return { modelId, since: since.toISOString(), versions: result };
}

// ---------------------------------------------------------------- drift

/** Population stability index between two category distributions (ε-smoothed). */
export function psi(reference: Record<string, number>, current: Record<string, number>): number {
  const keys = [...new Set([...Object.keys(reference), ...Object.keys(current)])];
  const rt = keys.reduce((s, k) => s + (reference[k] ?? 0), 0), ct = keys.reduce((s, k) => s + (current[k] ?? 0), 0);
  if (!rt || !ct) return 0;
  const e = 1e-4;
  return r3(keys.reduce((s, k) => {
    const r = Math.max((reference[k] ?? 0) / rt, e), c = Math.max((current[k] ?? 0) / ct, e);
    return s + (c - r) * Math.log(c / r);
  }, 0));
}

const bucketOf = (modelId: string, output: Record<string, unknown>): string => {
  if (modelId === "merchant-health") return String(output.state);
  if (modelId === "repayment-pattern") return String(output.status);
  const p = Number(output.probability);
  return p < 0.2 ? "0.0–0.2" : p < 0.4 ? "0.2–0.4" : p < 0.6 ? "0.4–0.6" : p < 0.8 ? "0.6–0.8" : "0.8–1.0";
};

export const DRIFT_THRESHOLDS = { moderate: 0.1, material: 0.25 } as const;

/**
 * Output (prediction) drift and one key feature's drift, per model version:
 * last 7 days vs the 28 days before. PSI ≥ 0.25 is "material": logged as
 * `intelligence.drift` (an alert source) and shown on the admin screen.
 */
export async function driftReport(db: Executor, now = new Date()) {
  const cur = new Date(now.getTime() - 7 * DAY), ref = new Date(now.getTime() - 35 * DAY);
  const rows = await db
    .select({ modelId: intelligencePredictions.modelId, version: intelligencePredictions.modelVersion, dataThrough: intelligencePredictions.dataThrough, output: intelligencePredictions.output, features: intelligencePredictions.features })
    .from(intelligencePredictions)
    .where(and(gte(intelligencePredictions.dataThrough, ref), lte(intelligencePredictions.dataThrough, now)))
    .limit(300_000);
  const groups = new Map<string, { ref: Record<string, number>; cur: Record<string, number>; fref: Record<string, number>; fcur: Record<string, number> }>();
  const featureBucket = (modelId: string, f: Record<string, unknown>) => {
    const v = Number(modelId === "merchant-health" ? f.tx_7d_v1 : f.days_since_last_payment_v1);
    if (!Number.isFinite(v)) return "missing";
    return v < 3 ? "<3" : v < 7 ? "3–7" : v < 14 ? "7–14" : v < 30 ? "14–30" : "≥30";
  };
  for (const r of rows) {
    const k = `${r.modelId}|${r.version}`;
    const g = groups.get(k) ?? { ref: {}, cur: {}, fref: {}, fcur: {} };
    const isCur = r.dataThrough >= cur;
    const b = bucketOf(r.modelId, r.output);
    const fb = featureBucket(r.modelId, r.features);
    (isCur ? g.cur : g.ref)[b] = ((isCur ? g.cur : g.ref)[b] ?? 0) + 1;
    (isCur ? g.fcur : g.fref)[fb] = ((isCur ? g.fcur : g.fref)[fb] ?? 0) + 1;
    groups.set(k, g);
  }
  const items = [...groups].map(([k, g]) => {
    const [modelId, version] = k.split("|") as [string, string];
    const out = psi(g.ref, g.cur), feat = psi(g.fref, g.fcur);
    const level = Math.max(out, feat) >= DRIFT_THRESHOLDS.material ? "material" : Math.max(out, feat) >= DRIFT_THRESHOLDS.moderate ? "moderate" : "stable";
    const enough = Object.values(g.ref).reduce((s, x) => s + x, 0) >= 30 && Object.values(g.cur).reduce((s, x) => s + x, 0) >= 30;
    if (enough && level === "material") log.warn("intelligence.drift", { modelId, version, outputPsi: out, featurePsi: feat });
    return { modelId, version, outputPsi: out, featurePsi: feat, level: enough ? level : "insufficient_data", reference: g.ref, current: g.cur };
  });
  return { window: { reference: [ref.toISOString(), cur.toISOString()], current: [cur.toISOString(), now.toISOString()] }, thresholds: DRIFT_THRESHOLDS, items };
}

// ---------------------------------------------------------------- fairness

/**
 * Adverse-output rate by group (merchant language; shop size by customers),
 * with n, ratio to the overall rate, and — where outcomes exist — the false
 * positive rate. Groups with n ≥ 30 and a ratio outside [0.8, 1.25] are
 * flagged for a person to review: a prompt for investigation, not a verdict.
 * No personal or demographic attribute of customers is used or inferred.
 */
export async function fairnessReport(db: Executor, modelId: "merchant-health" | "repayment-pattern" | "payment-delay", opts: { since?: Date; version?: string } = {}) {
  const since = opts.since ?? new Date(Date.now() - 90 * DAY);
  const rows = await db
    .select({ version: intelligencePredictions.modelVersion, output: intelligencePredictions.output, outcome: intelligencePredictions.outcome, shopId: intelligencePredictions.shopId, locale: users.locale })
    .from(intelligencePredictions)
    .innerJoin(shops, eq(shops.id, intelligencePredictions.shopId))
    .innerJoin(merchants, eq(merchants.id, shops.merchantId))
    .innerJoin(users, eq(users.id, merchants.ownerUserId))
    .where(and(eq(intelligencePredictions.modelId, modelId), gte(intelligencePredictions.dataThrough, since), opts.version ? eq(intelligencePredictions.modelVersion, opts.version) : undefined))
    .limit(300_000);
  const sizes = new Map<string, number>(
    (
      (await db.execute(sql`select shop_id as "shopId", count(*)::int as n from customer_accounts group by shop_id`)) as unknown as { rows: { shopId: string; n: number }[] }
    ).rows.map((r) => [r.shopId, r.n]),
  );
  const sizeBucket = (n: number) => (n < 50 ? "small (<50 customers)" : n < 300 ? "medium (50–299)" : "large (≥300)");
  const adverse = (o: Record<string, unknown>) => (modelId === "merchant-health" ? ["AT_RISK", "DORMANT"].includes(String(o.state)) : modelId === "repayment-pattern" ? o.status === "behind_pattern" : Number(o.probability) >= 0.5);
  const goodOutcome = (o: Record<string, unknown> | null) => (o === null ? null : modelId === "merchant-health" ? Boolean(o.active) : Boolean(o.paid));
  const overall = rows.length ? rows.filter((r) => adverse(r.output)).length / rows.length : 0;
  const summarise = (key: (r: (typeof rows)[number]) => string) => {
    const g = new Map<string, typeof rows>();
    for (const r of rows) g.set(key(r), [...(g.get(key(r)) ?? []), r]);
    return [...g].map(([group, rs]) => {
      const adv = rs.filter((r) => adverse(r.output));
      const withOutcome = adv.filter((r) => goodOutcome(r.outcome) !== null);
      const rate = adv.length / rs.length;
      const ratio = overall ? rate / overall : null;
      return { group, n: rs.length, adverseRate: r3(rate), ratioToOverall: ratio === null ? null : r3(ratio), falsePositiveShare: withOutcome.length ? r3(withOutcome.filter((r) => goodOutcome(r.outcome)).length / withOutcome.length) : null, review: rs.length >= 30 && ratio !== null && (ratio < 0.8 || ratio > 1.25) };
    });
  };
  return { modelId, since: since.toISOString(), n: rows.length, overallAdverseRate: r3(overall), byLanguage: summarise((r) => r.locale), bySize: summarise((r) => sizeBucket(sizes.get(r.shopId) ?? 0)) };
}

/** Admin: model health page data (evaluation, drift, fairness) for the models that store predictions. */
export async function modelHealth(db: Db, actor: Actor, now = new Date()) {
  requireAdminPermission(actor, "intelligence.view");
  const [delay, pattern, health, drift] = await Promise.all([storedEvaluation(db, "payment-delay"), storedEvaluation(db, "repayment-pattern"), storedEvaluation(db, "merchant-health"), driftReport(db, now)]);
  const [pending] = await db.select({ n: sql<number>`count(*)::int` }).from(intelligencePredictions).where(and(isNull(intelligencePredictions.outcome), lte(intelligencePredictions.horizonAt, now)));
  return { generatedAt: now.toISOString(), evaluation: [delay, pattern, health], drift, outcomesPending: pending?.n ?? 0 };
}

/** Retention (§47): predictions are derived data; older than the setting they are deleted. */
export async function purgePredictions(db: Db, days: number, now = new Date()) {
  const cutoff = new Date(now.getTime() - days * DAY);
  const r = await db.delete(intelligencePredictions).where(lte(intelligencePredictions.generatedAt, cutoff)).returning({ id: intelligencePredictions.id });
  return { deleted: r.length, cutoff: cutoff.toISOString() };
}
