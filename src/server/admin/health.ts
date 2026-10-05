import "server-only";
import { and, gte, inArray, isNull, lt, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { domainEvents, exportJobs, notifications, payments, paymentWebhooks, syncDevices, syncOperations } from "../db/schema";
import type { Actor } from "../auth/context";
import { getPaymentProvider } from "@/integrations/payments/provider";
import { configuredChannels } from "@/integrations/messaging/channels";
import { counter, requestStats, routeStats } from "../metrics";
import { breakerStates } from "../resilience/breaker";
import { deliveryStats } from "../webhooks/engine";
import { integritySummary } from "../integrity/checks";
import { jobHealth } from "../jobs/runner";
import { requireAdminPermission } from "./core";
import { getSetting } from "./settings";

/**
 * Platform health (Phase 7 §8, §70). Each service gets one status from
 * measured signals, with the numbers behind it. NOT_CONFIGURED is its own
 * status: an unconfigured provider is never shown as healthy.
 */
export type HealthStatus = "HEALTHY" | "DEGRADED" | "WARNING" | "CRITICAL" | "NOT_CONFIGURED";
const ORDER: HealthStatus[] = ["HEALTHY", "NOT_CONFIGURED", "DEGRADED", "WARNING", "CRITICAL"];
const worst = (a: HealthStatus[]) => a.reduce((w, s) => (ORDER.indexOf(s) > ORDER.indexOf(w) ? s : w), "HEALTHY" as HealthStatus);

export async function platformHealth(db: Db, actor: Actor) {
  requireAdminPermission(actor, "health.view");
  const hour = new Date(Date.now() - 3_600_000);

  const api = requestStats();
  const apiStatus: HealthStatus =
    api.errorRate === null ? "HEALTHY" : api.errorRate >= 10 ? "CRITICAL" : api.errorRate >= 1 ? "WARNING" : (api.p95Ms ?? 0) > 1_000 ? "DEGRADED" : "HEALTHY";

  let dbMs: number | null = null;
  let dbStatus: HealthStatus;
  try {
    const t = Date.now();
    await db.execute(sql`select 1`);
    dbMs = Date.now() - t;
    dbStatus = dbMs > 1_000 ? "WARNING" : dbMs > 200 ? "DEGRADED" : "HEALTHY";
  } catch {
    dbStatus = "CRITICAL";
  }

  const provider = getPaymentProvider();
  const [p] = await db
    .select({
      terminal: sql<number>`count(*) filter (where status in ('succeeded','refunded','failed','cancelled','expired'))::int`,
      failed: sql<number>`count(*) filter (where status in ('failed','cancelled','expired'))::int`,
      review: sql<number>`count(*) filter (where ledger_status = 'needs_review')::int`,
    })
    .from(payments)
    .where(gte(payments.updatedAt, hour));
  const [w] = await db.select({ rejected: sql<number>`count(*) filter (where outcome = 'rejected')::int`, total: sql<number>`count(*)::int` }).from(paymentWebhooks).where(gte(paymentWebhooks.receivedAt, hour));
  const payFailure = p!.terminal ? p!.failed / p!.terminal : 0;
  const payStatus: HealthStatus = !provider ? "NOT_CONFIGURED" : p!.review > 0 || (p!.terminal >= 10 && payFailure > 0.3) ? "CRITICAL" : w!.rejected >= 5 || payFailure > 0.1 ? "WARNING" : "HEALTHY";

  const channels = configuredChannels();
  const [n] = await db
    .select({
      ok: sql<number>`count(*) filter (where status in ('sent','delivered'))::int`,
      failed: sql<number>`count(*) filter (where status = 'failed')::int`,
      backlog: sql<number>`count(*) filter (where status in ('queued','retrying','processing') and created_at < now() - interval '10 minutes')::int`,
    })
    .from(notifications)
    .where(gte(notifications.createdAt, hour));
  const noteStatus: HealthStatus = !channels.length ? "NOT_CONFIGURED" : n!.failed >= 5 && n!.ok === 0 ? "CRITICAL" : n!.backlog >= 50 || (n!.ok + n!.failed > 0 && n!.failed / (n!.ok + n!.failed) > 0.2) ? "WARNING" : "HEALTHY";

  const oldestHours = await getSetting(db, "alert_sync_oldest_pending_hours");
  const largeQueue = await getSetting(db, "alert_sync_large_queue");
  const [s] = await db.select({ received: sql<number>`count(*)::int`, rejected: sql<number>`count(*) filter (where status = 'rejected')::int` }).from(syncOperations).where(gte(syncOperations.lastReceivedAt, hour));
  const [d] = await db
    .select({
      large: sql<number>`count(*) filter (where queue_size >= ${largeQueue})::int`,
      old: sql<number>`count(*) filter (where queue_size > 0 and oldest_pending_at < now() - make_interval(hours => ${oldestHours}))::int`,
      pending: sql<number>`coalesce(sum(queue_size), 0)::int`,
    })
    .from(syncDevices);
  const syncStatus: HealthStatus = d!.old > 0 ? "CRITICAL" : d!.large > 0 || (s!.received >= 20 && s!.rejected / s!.received > 0.2) ? "WARNING" : "HEALTHY";

  const [q] = await db.select({ events: sql<number>`count(*)::int` }).from(domainEvents).where(and(isNull(domainEvents.publishedAt), lt(domainEvents.createdAt, new Date(Date.now() - 10 * 60_000))));
  const [x] = await db.select({ exports: sql<number>`count(*)::int` }).from(exportJobs).where(and(inArray(exportJobs.status, ["requested", "processing"]), lt(exportJobs.createdAt, new Date(Date.now() - 10 * 60_000))));
  const queueStatus: HealthStatus = q!.events >= 100 || n!.backlog >= 200 ? "CRITICAL" : q!.events > 0 || x!.exports > 0 || n!.backlog >= 50 ? "WARNING" : "HEALTHY";

  // Phase 16: outbound webhooks, scheduled jobs, data integrity, provider circuits.
  const wh = await deliveryStats(db);
  const webhookStatus: HealthStatus = wh.overdue >= 100 ? "CRITICAL" : wh.overdue > 0 || wh.dead > 0 ? "WARNING" : "HEALTHY";
  const jobs = await jobHealth(db);
  const cronConfigured = Boolean(process.env.KREDI_CRON_SECRET);
  const jobsStatus: HealthStatus = !cronConfigured ? "NOT_CONFIGURED" : jobs.some((j) => j.stale && (j.job === "notifications" || j.job === "integrity")) ? "CRITICAL" : jobs.some((j) => j.stale || j.lastStatus === "failed") ? "WARNING" : "HEALTHY";
  const integrity = await integritySummary(db);
  const integrityStatus: HealthStatus = (integrity.open.critical ?? 0) > 0 ? "CRITICAL" : (integrity.open.high ?? 0) > 0 ? "WARNING" : (integrity.open.medium ?? 0) > 0 ? "DEGRADED" : "HEALTHY";
  const breakers = breakerStates();
  const breakerStatus: HealthStatus = breakers.some((b) => b.state === "open") ? "WARNING" : breakers.some((b) => b.state === "half_open") ? "DEGRADED" : "HEALTHY";

  const services = [
    { service: "api", status: apiStatus, signals: { requests5m: api.requests, errorRatePct: api.errorRate, p50Ms: api.p50Ms, p95Ms: api.p95Ms, sinceStartMs: api.sinceStartMs } },
    { service: "database", status: dbStatus, signals: { pingMs: dbMs } },
    { service: "payments", status: payStatus, signals: { provider: provider?.name ?? null, terminal1h: p!.terminal, failed1h: p!.failed, needsReview: p!.review, webhooksRejected1h: w!.rejected } },
    { service: "notifications", status: noteStatus, signals: { channels, sent1h: n!.ok, failed1h: n!.failed, backlog: n!.backlog } },
    { service: "sync", status: syncStatus, signals: { received1h: s!.received, rejected1h: s!.rejected, devicesLargeQueue: d!.large, devicesOldPending: d!.old, pendingReported: d!.pending } },
    { service: "queues", status: queueStatus, signals: { unpublishedEvents: q!.events, staleExports: x!.exports, notificationBacklog: n!.backlog } },
    { service: "webhooks", status: webhookStatus, signals: { pending: wh.pending, overdue: wh.overdue, delivered24h: wh.delivered, dead: wh.dead, retried24h: wh.retried, p95DeliveryMs: wh.p95DeliveryMs } },
    { service: "jobs", status: jobsStatus, signals: { cronConfigured, jobs } },
    { service: "integrity", status: integrityStatus, signals: { open: integrity.open, recent: integrity.recent.slice(0, 10) } },
    { service: "providers", status: breakerStatus, signals: { circuits: breakers, openRejections: counter("circuit_open_rejections") } },
  ] as const;
  return { overall: worst(services.map((x) => x.status)), services, routes: routeStats(), checkedAt: new Date().toISOString() };
}

