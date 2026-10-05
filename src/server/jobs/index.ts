import "server-only";
import { and, eq, lt, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { jobRuns, webhookDeliveries } from "../db/schema";
import { processNotifications } from "../domain/notifications";
import { expireStalePayments } from "../domain/payments";
import { processWebhookDeliveries } from "../webhooks/engine";
import { runIntegrityChecks } from "../integrity/checks";
import { runAnomalyDetection } from "../intelligence/anomalies";
import { runAutomatedReminders } from "../intelligence/reminders";
import { purgeAiUsage } from "../intelligence/ai/usage";
import { purgeRateLimitCounters } from "../resilience/rate-limit";
import { log } from "../log";
import { failStaleExportJobs, processExportJobs } from "../admin/exports";
import { purgeJobRuns, runJob, type JobName } from "./runner";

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
  maintenance: (db) =>
    steps([
      ["rateLimits", () => purgeRateLimitCounters(db)],
      ["jobRuns", () => purgeJobRuns(db)],
      ["staleExports", () => failStaleExportJobs(db)],
      // Delivery history: delivered rows are kept 90 days; dead letters are kept until reviewed.
      ["webhookHistory", () => db.delete(webhookDeliveries).where(and(eq(webhookDeliveries.status, "delivered"), lt(webhookDeliveries.createdAt, new Date(Date.now() - 90 * 86_400_000))))],
    ]),
};

export function runNamedJob(db: Db, job: JobName, opts: { full?: boolean } = {}) {
  return runJob(db, job, () => DEFINITIONS[job](db, opts));
}
