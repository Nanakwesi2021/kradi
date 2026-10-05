import "server-only";
import { and, gte, inArray, isNull, lt, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { domainEvents, exportJobs, notifications, payments, paymentWebhooks, syncDevices, syncOperations } from "../db/schema";
import type { Actor } from "../auth/context";
import { getPaymentProvider } from "@/integrations/payments/provider";
import { configuredChannels } from "@/integrations/messaging/channels";
import { requestStats } from "../metrics";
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

  const services = [
    { service: "api", status: apiStatus, signals: { requests5m: api.requests, errorRatePct: api.errorRate, p50Ms: api.p50Ms, p95Ms: api.p95Ms, sinceStartMs: api.sinceStartMs } },
    { service: "database", status: dbStatus, signals: { pingMs: dbMs } },
    { service: "payments", status: payStatus, signals: { provider: provider?.name ?? null, terminal1h: p!.terminal, failed1h: p!.failed, needsReview: p!.review, webhooksRejected1h: w!.rejected } },
    { service: "notifications", status: noteStatus, signals: { channels, sent1h: n!.ok, failed1h: n!.failed, backlog: n!.backlog } },
    { service: "sync", status: syncStatus, signals: { received1h: s!.received, rejected1h: s!.rejected, devicesLargeQueue: d!.large, devicesOldPending: d!.old, pendingReported: d!.pending } },
    { service: "queues", status: queueStatus, signals: { unpublishedEvents: q!.events, staleExports: x!.exports, notificationBacklog: n!.backlog } },
  ] as const;
  return { overall: worst(services.map((x) => x.status)), services, checkedAt: new Date().toISOString() };
}

