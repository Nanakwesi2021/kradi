import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import { shopHistories } from "@/server/intelligence/features";
import { backtest, driftReport, fairnessReport, recordOutcomes, runSnapshot, storedEvaluation } from "@/server/intelligence/evaluation";
import { setDeployment } from "@/server/intelligence/registry";
import { adminSession, freshDb } from "../helpers";
import { buildWorld, type World } from "./synthetic";

/**
 * Model evaluation on SYNTHETIC data (Phase 18 §23–§26, §78, §84). Every
 * number written to docs/perf/phase18-eval.json is measured here, on the
 * seeded world described in synthetic.ts — not on real merchants. Real-data
 * performance is NOT MEASURED (no production data exists).
 */
const OUT = "docs/perf/phase18-eval.json";
const DAY = 86_400_000;
const merge = (patch: Record<string, unknown>) => {
  let cur: Record<string, unknown> = {};
  try {
    cur = JSON.parse(readFileSync(OUT, "utf8")) as Record<string, unknown>;
  } catch {
    /* first write */
  }
  mkdirSync("docs/perf", { recursive: true });
  writeFileSync(OUT, JSON.stringify({ ...cur, ...patch }, null, 2) + "\n");
};

let db: Db;
let world: World;
const now = new Date();
const SPEC = {
  seed: 18,
  days: 180,
  stopShare: 0.15,
  shops: [
    { name: "Syn FR small", locale: "fr" as const, customers: 40 },
    { name: "Syn AR medium", locale: "ar" as const, customers: 120 },
    { name: "Syn EN medium", locale: "en" as const, customers: 80 },
    { name: "Syn FR medium", locale: "fr" as const, customers: 100 },
  ],
};

beforeAll(async () => {
  db = await freshDb();
  const t0 = performance.now();
  world = await buildWorld(db, SPEC, now);
  merge({ dataset: { kind: "synthetic", generator: "tests/phase18/synthetic.ts", ...SPEC, ledgerRows: world.rows, customers: world.shops.reduce((s, x) => s + x.customers, 0), stoppedCustomers: world.stopped, buildMs: Math.round(performance.now() - t0) } });
}, 600_000);

describe("payment-delay and repayment-pattern backtest (synthetic)", () => {
  it("computes Brier, AUC, calibration, precision/recall and coverage per version from history alone", { timeout: 600_000 }, async () => {
    const t0 = performance.now();
    const union = new Map<string, Awaited<ReturnType<typeof shopHistories>>["histories"] extends Map<string, infer V> ? V : never>();
    for (const s of world.shops) {
      const { histories, quality } = await shopHistories(db, s.shopId, { now, sinceDays: SPEC.days + 5 });
      expect(quality.status).toBe("ok");
      for (const [k, v] of histories) union.set(k, v);
    }
    const total = backtest(union, { from: new Date(now.getTime() - (SPEC.days - 60) * DAY), to: now, stepDays: 7 });
    const ms = Math.round(performance.now() - t0);
    for (const v of ["payment-delay/1", "payment-delay/2", "payment-delay/3"] as const) {
      const m = total.delay[v];
      expect(m.n).toBeGreaterThan(100);
      expect(m.brier).not.toBeNull();
      expect(m.auc).not.toBeNull();
    }
    // v2/v3 answer at least as often as v1 by construction (they can lean on the shop prior).
    expect(total.delay["payment-delay/2"].coverage!).toBeGreaterThanOrEqual(total.delay["payment-delay/1"].coverage!);
    expect(total.delay["payment-delay/3"].coverage!).toBeGreaterThanOrEqual(total.delay["payment-delay/1"].coverage!);
    merge({ backtest: { note: "pooled over all synthetic shops", window: { fromDaysAgo: SPEC.days - 60, stepDays: 7, horizonDays: total.horizonDays }, durationMs: ms, delay: total.delay, pattern: total.pattern } });
  });
});

describe("shadow predictions, outcomes, evaluation, drift and fairness (synthetic)", () => {
  it("records active and shadow predictions daily, fills outcomes once, and evaluates versions side by side", { timeout: 600_000 }, async () => {
    const admin = await adminSession(db, "platform_owner", { stepUp: true });
    // payment-delay/1 shadow alongside the registry default (v2 shadow) is not possible (one shadow slot):
    // serve nothing, shadow v2 (default), then compare v1 by switching the shadow slot on alternate days.
    const t0 = performance.now();
    const snapshots: unknown[] = [];
    for (let d = 40; d >= 15; d--) {
      const at = new Date(now.getTime() - d * DAY);
      if (d === 30) await setDeployment(db, admin.actor, "payment-delay", { shadow: "payment-delay/1", reason: "evaluate v1 against v2 on later days" }, "shadow");
      if (d === 22) await setDeployment(db, admin.actor, "payment-delay", { shadow: "payment-delay/3", reason: "back to v3 for the remaining days" }, "shadow");
      snapshots.push(await runSnapshot(db, { now: at }));
    }
    const snapMs = Math.round(performance.now() - t0);
    const again = await runSnapshot(db, { now: new Date(now.getTime() - 15 * DAY) });
    expect(again).toEqual({ health: 0, pattern: 0, delay: 0, skippedShops: 0 });
    const t1 = performance.now();
    const outcomes = await recordOutcomes(db, now);
    const outMs = Math.round(performance.now() - t1);
    expect(outcomes.customer).toBeGreaterThan(0);
    expect(await recordOutcomes(db, now)).toEqual({ customer: 0, shop: 0 });
    const delay = await storedEvaluation(db, "payment-delay", { since: new Date(now.getTime() - 60 * DAY) });
    const pattern = await storedEvaluation(db, "repayment-pattern", { since: new Date(now.getTime() - 60 * DAY) });
    const health = await storedEvaluation(db, "merchant-health", { since: new Date(now.getTime() - 60 * DAY) });
    expect(Object.keys(delay.versions).sort()).toEqual(["payment-delay/1", "payment-delay/3"]);
    const counts = ((await db.execute(sql`select model_id, model_version, mode, count(*)::int n from intelligence_predictions group by 1,2,3 order by 1,2,3`)) as unknown as { rows: unknown[] }).rows;
    merge({ storedEvaluation: { snapshots: 26, snapshotMs: snapMs, outcomes, outcomesMs: outMs, predictions: counts, delay: delay.versions, pattern: pattern.versions, health: health.versions } });

    const drift = await driftReport(db, new Date(now.getTime() - 14 * DAY));
    const fair = { health: await fairnessReport(db, "merchant-health", { since: new Date(now.getTime() - 60 * DAY) }), pattern: await fairnessReport(db, "repayment-pattern", { since: new Date(now.getTime() - 60 * DAY) }), delay: await fairnessReport(db, "payment-delay", { since: new Date(now.getTime() - 60 * DAY), version: "payment-delay/3" }) };
    merge({ drift: drift.items.map(({ reference, current, ...x }) => ({ ...x, reference, current })), fairness: fair });
    expect(drift.items.length).toBeGreaterThan(0);
  });
});
