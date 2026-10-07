import "server-only";
import { and, eq, lt, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { jobRuns, webhookDeliveries } from "../db/schema";
import { processNotifications } from "../domain/notifications";
import { expireStalePayments, processOpenRefunds, recoverUnpostedPayments } from "../domain/payments";
import { recoverExecutingCorrections } from "../admin/transactions";
import { expireInvitations } from "../network/connections";
import { purgePartnerTokens } from "../network/partners";
import { driftReport, purgePredictions, recordOutcomes, runSnapshot, snapshotDoneToday } from "../intelligence/evaluation";
import { isEnabled } from "../admin/flags";
import { getSetting } from "../admin/settings";
import { releaseStaleIdempotency } from "../finance/idempotency";
import { dailyPaymentReconciliation } from "../finance/reconciliation";
import { detectDelayedSettlements, importSettlements, postPaymentJournal, recoverExecutingAdjustments } from "../finance/settlement";
import { processWebhookDeliveries } from "../webhooks/engine";
import { runIntegrityChecks } from "../integrity/checks";
import { runAnomalyDetection } from "../intelligence/anomalies";
import { runAutomatedReminders } from "../intelligence/reminders";
import { purgeAiUsage } from "../intelligence/ai/usage";
import { purgeRateLimitCounters } from "../resilience/rate-limit";
import { log } from "../log";
import { failStaleExportJobs, processExportJobs } from "../admin/exports";
import { purgeJobRuns, runJob, type JobName } from "./runner";
import { detectLowStock, runAutomations, runInactiveCustomers } from "../commerce/automation";
import { processImports } from "../commerce/imports";

/** Independent steps inside one job: one failing never stops the others. */
async function steps(entries: [string, () => Promise<unknown>][]) {
  const out: Record<string, { ok: boolean; ms: number; result?: unknown }> = {};
  for (const [name, fn] of entries) {
    const t = Date.now();
    try {
      out[name] = { ok: true, ms: Date.now() - t, result: await fn() };
      out[name]!.ms = Date.now() - t;
    } catch (error) {
      out[name] = { ok: false, ms: Date.now() - t };
      log.error("job.step_failed", { step: name, error });
    }
  }
  return out;
}

const DEFINITIONS: Record<JobName, (db: Db, opts: { full?: boolean }) => Promise<unknown>> = {
  // Payments first: expiring or confirming them emits events the notification step then sends.
  notifications: (db) =>
    steps([
      ["payments", () => expireStalePayments(db)],
      // Phase 17 recovery (always on): verified payments not yet posted, refunds left mid-way.
      ["paymentPostingRecovery", () => recoverUnpostedPayments(db)],
      ["refunds", () => processOpenRefunds(db)],
      ["notifications", () => processNotifications(db)],
      // Exports requested while no request-scoped worker ran (restart, crash) are picked up here.
      ["exports", () => processExportJobs(db)],
    ]),
  webhooks: (db) => processWebhookDeliveries(db, { limit: 200, concurrency: 10 }),
  intelligence: (db) =>
    steps([
      ["anomalies", () => runAnomalyDetection(db)],
      ["reminders", () => runAutomatedReminders(db)],
      ["aiRetention", () => purgeAiUsage(db)],
      // Phase 18: one snapshot per day (idempotent per model, version, subject and day), then outcomes and drift.
      ["snapshot", async () => ((await snapshotDoneToday(db)) ? { skipped: "already_today" } : runSnapshot(db))],
      ["outcomes", () => recordOutcomes(db)],
      ["drift", async () => (await driftReport(db)).items.filter((i) => i.level === "material").length],
      ["predictionRetention", async () => purgePredictions(db, await getSetting(db, "intelligence_prediction_retention_days"))],
    ]),
  integrity: async (db, opts) => {
    if (opts.full) return runIntegrityChecks(db);
    // Incremental: accounts active since the previous successful run (with overlap), at most 24 h back.
    const [last] = await db
      .select({ at: sql<Date | null>`max(${jobRuns.startedAt})` })
      .from(jobRuns)
      .where(and(eq(jobRuns.job, "integrity"), eq(jobRuns.status, "succeeded")));
    const since = new Date(Math.max(Date.now() - 86_400_000, (last?.at ? new Date(last.at).getTime() : 0) - 10 * 60_000));
    return runIntegrityChecks(db, { since });
  },
  finance: async (db) => {
    const always = await steps([
      ["corrections", () => recoverExecutingCorrections(db)],
      ["adjustments", () => recoverExecutingAdjustments(db)],
      ["idempotency", () => releaseStaleIdempotency(db)],
    ]);
    // Domain C/D infrastructure: flag-gated, sandbox provider only until approved (ARCHITECTURALLY_READY_NOT_ACTIVATED).
    if (!(await isEnabled(db, "finance_infrastructure"))) return { ...always, infrastructure: "disabled" };
    const now = new Date();
    const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    return {
      ...always,
      ...(await steps([
        ["paymentJournal", () => postPaymentJournal(db)],
        ["settlements", () => importSettlements(db, new Date(dayStart.getTime() - 3 * 86_400_000), new Date(dayStart.getTime() + 86_400_000))],
        ["paymentReconciliation", () => dailyPaymentReconciliation(db, now)],
        ["delayedSettlements", () => detectDelayedSettlements(db, now)],
      ])),
    };
  },
  maintenance: (db) =>
    steps([
      ["rateLimits", () => purgeRateLimitCounters(db)],
      ["jobRuns", () => purgeJobRuns(db)],
      ["staleExports", () => failStaleExportJobs(db)],
      // Delivery history: delivered rows are kept 90 days; dead letters are kept until reviewed.
      ["webhookHistory", () => db.delete(webhookDeliveries).where(and(eq(webhookDeliveries.status, "delivered"), lt(webhookDeliveries.createdAt, new Date(Date.now() - 90 * 86_400_000))))],
      // Phase 19 network housekeeping.
      ["networkInvitations", () => expireInvitations(db)],
      ["partnerTokens", () => purgePartnerTokens(db)],
    ]),
  // Phase 20 commerce. Each step is independent; none touches a financial table.
  commerce: async (db) => {
    if (!(await isEnabled(db, "commerce_os"))) {
      // Platform flag off: shops with a per-shop override may still need their imports and alerts.
      const any = await db.execute(sql`select 1 from feature_flag_states where flag = 'commerce_os' and enabled limit 1`);
      if (!(any as unknown as { rows: unknown[] }).rows.length) return { disabled: true };
    }
    const hour = new Date().getUTCHours();
    return steps([
      ["imports", () => processImports(db)],
      ["lowStock", () => detectLowStock(db)],
      ["automations", () => runAutomations(db)],
      // Inactive customers: once a day (03:00 UTC hour), keyed per month, so repeats are harmless.
      ["inactiveCustomers", async () => (hour === 3 ? runInactiveCustomers(db) : { skipped: "not_scheduled_hour" })],
    ]);
  },
};

export function runNamedJob(db: Db, job: JobName, opts: { full?: boolean } = {}) {
  return runJob(db, job, () => DEFINITIONS[job](db, opts));
}
