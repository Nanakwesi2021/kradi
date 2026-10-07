import "server-only";
import { randomUUID } from "node:crypto";
import { and, desc, eq, lt, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { jobRuns } from "../db/schema";
import { log } from "../log";
import { newSpanId, runWithContext, traceFromHeader } from "../observability/context";
import { withTimeout } from "../resilience/timeout";

/**
 * Scheduled job runner (Phase 16 §21). Every run gets a row in job_runs:
 * unique id, status, started/finished time, timeout, result or failure
 * reason. At most one run of a job at a time: a partial unique index on
 * (job) where status = 'running' makes a second start a `skipped` run
 * instead of a parallel one. A run whose process died is closed as
 * `failed: timed_out` by the next start after its timeout.
 */
export const JOBS = {
  notifications: { everySec: 60, timeoutMs: 55_000 },
  webhooks: { everySec: 60, timeoutMs: 55_000 },
  intelligence: { everySec: 900, timeoutMs: 600_000 },
  integrity: { everySec: 900, timeoutMs: 600_000 },
  maintenance: { everySec: 3_600, timeoutMs: 600_000 },
  finance: { everySec: 900, timeoutMs: 600_000 },
  /** Phase 20: low-stock scan, automations, imports. Does nothing for a shop without commerce. */
  commerce: { everySec: 300, timeoutMs: 280_000 },
} as const;
export type JobName = keyof typeof JOBS;

export async function runJob<T>(db: Db, job: JobName, fn: () => Promise<T>): Promise<{ runId: string | null; status: "succeeded" | "failed" | "skipped"; result?: T }> {
  const { timeoutMs } = JOBS[job];
  const obs = { requestId: randomUUID(), traceId: traceFromHeader(null).traceId, spanId: newSpanId(), operation: `job:${job}` };
  return runWithContext(obs, async () => {
    await db
      .update(jobRuns)
      .set({ status: "failed", error: "timed_out", finishedAt: new Date() })
      .where(and(eq(jobRuns.job, job), eq(jobRuns.status, "running"), lt(jobRuns.timeoutAt, new Date())));
    const [run] = await db
      .insert(jobRuns)
      .values({ job, timeoutAt: new Date(Date.now() + timeoutMs), traceId: obs.traceId })
      .onConflictDoNothing()
      .returning({ id: jobRuns.id });
    if (!run) {
      log.info("job.skipped", { job, reason: "already_running" });
      return { runId: null, status: "skipped" as const };
    }
    const started = Date.now();
    try {
      const result = await withTimeout(fn(), timeoutMs, `job_${job}_timeout`);
      await db.update(jobRuns).set({ status: "succeeded", finishedAt: new Date(), result: (result ?? null) as never }).where(eq(jobRuns.id, run.id));
      log.info("job.succeeded", { job, runId: run.id, ms: Date.now() - started });
      return { runId: run.id, status: "succeeded" as const, result };
    } catch (error) {
      const reason = error instanceof Error ? error.message.slice(0, 200) : "failed";
      await db.update(jobRuns).set({ status: "failed", finishedAt: new Date(), error: reason }).where(eq(jobRuns.id, run.id));
      log.error("job.failed", { job, runId: run.id, ms: Date.now() - started, error });
      return { runId: run.id, status: "failed" as const };
    }
  });
}

/** Latest run per job and whether the schedule looks stopped (no success within 3 intervals). */
export async function jobHealth(db: Db) {
  const out = [];
  for (const [job, cfg] of Object.entries(JOBS) as [JobName, (typeof JOBS)[JobName]][]) {
    const [last] = await db.select().from(jobRuns).where(eq(jobRuns.job, job)).orderBy(desc(jobRuns.startedAt)).limit(1);
    const [ok] = await db
      .select({ at: sql<Date | null>`max(${jobRuns.finishedAt})` })
      .from(jobRuns)
      .where(and(eq(jobRuns.job, job), eq(jobRuns.status, "succeeded")));
    const lastSuccess = ok?.at ? new Date(ok.at) : null;
    const stale = !lastSuccess || Date.now() - lastSuccess.getTime() > cfg.everySec * 3 * 1000;
    out.push({ job, everySec: cfg.everySec, lastStatus: last?.status ?? null, lastStartedAt: last?.startedAt ?? null, lastError: last?.error ?? null, lastSuccessAt: lastSuccess, stale });
  }
  return out;
}

export async function purgeJobRuns(db: Db): Promise<void> {
  await db.delete(jobRuns).where(and(lt(jobRuns.startedAt, new Date(Date.now() - 30 * 86_400_000)), sql`${jobRuns.status} <> 'running'`));
}
