import "server-only";
import { and, desc, eq, gte, inArray, or, sql } from "drizzle-orm";
import { missingTranslations } from "@/i18n/translate";
import type { Db } from "../db/client";
import { auditLogs, notificationAttempts, notifications, paymentAttempts, paymentEvents, paymentReconciliationFindings, paymentRefunds, paymentWebhooks, payments, syncDevices, syncOperations } from "../db/schema";
import { SYNC_PROTOCOL } from "@/lib/sync-protocol";
import { AppError } from "../errors";
import { counter } from "../metrics";
import type { Actor } from "../auth/context";
import { writeAudit } from "./audit";
import { requireAdminPermission } from "../admin/core";
import { getSetting } from "../admin/settings";
import { requestStats } from "../metrics";
import { retryNotification } from "./notifications";

/**
 * Platform admin tooling (Phase 5 §46, §58–59). Admin only; no provider
 * credentials, no card data (never stored), phone numbers masked.
 */
const maskPhone = (p: string) => (p.length > 6 ? `${p.slice(0, 4)}•••••${p.slice(-2)}` : "•••");

export async function adminFindPayments(db: Db, actor: Actor, q: { search?: string; status?: string; limit?: number }) {
  requireAdminPermission(actor, "payment.view");
  const s = q.search?.trim();
  const conds = [
    s ? or(sql`${payments.id}::text = ${s}`, eq(payments.providerReference, s), sql`exists (select 1 from ${paymentAttempts} a where a.payment_id = ${payments.id} and a.provider_reference = ${s})`) : undefined,
    q.status ? sql`${payments.status}::text = ${q.status}` : undefined,
  ];
  const rows = await db.select().from(payments).where(and(...conds)).orderBy(desc(payments.createdAt)).limit(Math.min(q.limit ?? 50, 200));
  await writeAudit(db, { shopId: null, actorUserId: actor.userId, action: "admin.lookup", entityType: "payment", metadata: { search: s ?? null, status: q.status ?? null } });
  return rows;
}

export async function adminPaymentDetail(db: Db, actor: Actor, paymentId: string) {
  requireAdminPermission(actor, "payment.view");
  const [p] = await db.select().from(payments).where(eq(payments.id, paymentId)).limit(1);
  if (!p) throw new AppError("NOT_FOUND");
  const [attempts, events, webhooks, refunds] = await Promise.all([
    db.select().from(paymentAttempts).where(eq(paymentAttempts.paymentId, p.id)).orderBy(paymentAttempts.attemptNo),
    db.select().from(paymentEvents).where(eq(paymentEvents.paymentId, p.id)).orderBy(paymentEvents.createdAt),
    db.select().from(paymentWebhooks).where(eq(paymentWebhooks.paymentId, p.id)).orderBy(paymentWebhooks.receivedAt),
    db.select().from(paymentRefunds).where(eq(paymentRefunds.paymentId, p.id)),
  ]);
  await writeAudit(db, { shopId: p.shopId, actorUserId: actor.userId, action: "admin.lookup", entityType: "payment", entityId: p.id });
  // Traceability (§45): payment → attempts → provider references → webhooks → ledger transaction → account/shop.
  return { payment: p, attempts: attempts.map((a) => ({ ...a, checkoutUrl: null })), events, webhooks, refunds };
}

export async function adminWebhooks(db: Db, actor: Actor, q: { outcome?: string; limit?: number }) {
  requireAdminPermission(actor, "payment.view");
  return db
    .select()
    .from(paymentWebhooks)
    .where(q.outcome ? eq(paymentWebhooks.outcome, q.outcome) : undefined)
    .orderBy(desc(paymentWebhooks.receivedAt))
    .limit(Math.min(q.limit ?? 50, 200));
}

export async function adminNotifications(db: Db, actor: Actor, q: { status?: string; limit?: number }) {
  requireAdminPermission(actor, "notification.view");
  const rows = await db
    .select({
      id: notifications.id,
      shopId: notifications.shopId,
      template: notifications.template,
      channel: notifications.channel,
      locale: notifications.locale,
      status: notifications.status,
      attempts: notifications.attempts,
      lastError: notifications.lastError,
      recipientPhone: notifications.recipientPhone,
      createdAt: notifications.createdAt,
      sentAt: notifications.sentAt,
    })
    .from(notifications)
    .where(q.status ? sql`${notifications.status}::text = ${q.status}` : undefined)
    .orderBy(desc(notifications.createdAt))
    .limit(Math.min(q.limit ?? 50, 200));
  return rows.map((r) => ({ ...r, recipientPhone: maskPhone(r.recipientPhone) }));
}

export async function adminNotificationAttempts(db: Db, actor: Actor, notificationId: string) {
  requireAdminPermission(actor, "notification.view");
  return db.select().from(notificationAttempts).where(eq(notificationAttempts.notificationId, notificationId)).orderBy(notificationAttempts.attemptNo);
}

export async function adminRetryNotification(db: Db, actor: Actor, notificationId: string) {
  requireAdminPermission(actor, "notification.retry");
  const r = await retryNotification(db, notificationId);
  if (!r.requeued) throw new AppError("CONFLICT");
  await writeAudit(db, { shopId: null, actorUserId: actor.userId, action: "notification.retried", entityType: "notification", entityId: notificationId });
  return r;
}

// ---------------------------------------------------------------- metrics and alerts

const pct = (n: number, d: number) => (d === 0 ? null : Math.round((n / d) * 1000) / 10);

export async function operationalMetrics(db: Db, actor: Actor, windowHours = 24) {
  requireAdminPermission(actor, "health.view");
  const since = new Date(Date.now() - windowHours * 3_600_000);
  const [pay] = await db
    .select({
      total: sql<number>`count(*)::int`,
      succeeded: sql<number>`count(*) filter (where status in ('succeeded','refunded'))::int`,
      failed: sql<number>`count(*) filter (where status in ('failed','cancelled','expired'))::int`,
      open: sql<number>`count(*) filter (where status in ('initiated','pending','processing'))::int`,
      review: sql<number>`count(*) filter (where ledger_status = 'needs_review')::int`,
    })
    .from(payments)
    .where(gte(payments.createdAt, since));
  const [hooks] = await db
    .select({
      total: sql<number>`count(*)::int`,
      rejected: sql<number>`count(*) filter (where outcome = 'rejected')::int`,
      p50: sql<number | null>`percentile_cont(0.5) within group (order by processing_ms)`,
      p95: sql<number | null>`percentile_cont(0.95) within group (order by processing_ms)`,
    })
    .from(paymentWebhooks)
    .where(gte(paymentWebhooks.receivedAt, since));
  const [notes] = await db
    .select({
      total: sql<number>`count(*)::int`,
      ok: sql<number>`count(*) filter (where status in ('sent','delivered'))::int`,
      failed: sql<number>`count(*) filter (where status = 'failed')::int`,
      skipped: sql<number>`count(*) filter (where status = 'skipped')::int`,
      backlog: sql<number>`count(*) filter (where status in ('queued','retrying','processing') and created_at < now() - interval '10 minutes')::int`,
      latencyP50: sql<number | null>`percentile_cont(0.5) within group (order by extract(epoch from (sent_at - created_at)) * 1000) filter (where sent_at is not null)`,
    })
    .from(notifications)
    .where(gte(notifications.createdAt, since));
  const missing = missingTranslations();
  const terminal = (pay?.succeeded ?? 0) + (pay?.failed ?? 0);
  return {
    windowHours,
    payments: {
      total: pay?.total ?? 0,
      successRate: pct(pay?.succeeded ?? 0, terminal),
      failureRate: pct(pay?.failed ?? 0, terminal),
      pendingRate: pct(pay?.open ?? 0, pay?.total ?? 0),
      needsReview: pay?.review ?? 0,
    },
    webhooks: {
      total: hooks?.total ?? 0,
      failureRate: pct(hooks?.rejected ?? 0, hooks?.total ?? 0),
      latencyP50Ms: hooks?.p50 === null || hooks?.p50 === undefined ? null : Math.round(Number(hooks.p50)),
      latencyP95Ms: hooks?.p95 === null || hooks?.p95 === undefined ? null : Math.round(Number(hooks.p95)),
      duplicatesSinceStart: counter("webhook_duplicates"),
    },
    notifications: {
      total: notes?.total ?? 0,
      successRate: pct(notes?.ok ?? 0, (notes?.ok ?? 0) + (notes?.failed ?? 0)),
      failureRate: pct(notes?.failed ?? 0, (notes?.ok ?? 0) + (notes?.failed ?? 0)),
      skipped: notes?.skipped ?? 0,
      backlog: notes?.backlog ?? 0,
      deliveryLatencyP50Ms: notes?.latencyP50 === null || notes?.latencyP50 === undefined ? null : Math.round(Number(notes.latencyP50)),
    },
    sync: await syncMetrics(db, since),
    translations: { missingKeys: missing.length, missingLookups: missing.reduce((s, m) => s + m.count, 0) },
    receipts: { generationFailuresSinceStart: counter("receipt_generation_failures") },
  };
}

/**
 * Offline sync visibility (Phase 6 §49). The server sees what devices sent
 * and what they report about their own queue; operations that never reached
 * the server are visible only through that report (queue size, oldest).
 */
async function syncMetrics(db: Db, since: Date) {
  const [o] = await db
    .select({
      total: sql<number>`count(*)::int`,
      applied: sql<number>`count(*) filter (where status = 'applied')::int`,
      rejected: sql<number>`count(*) filter (where status = 'rejected')::int`,
      retried: sql<number>`count(*) filter (where receive_count > 1)::int`,
      retries: sql<number>`coalesce(sum(receive_count - 1), 0)::int`,
      mismatches: sql<number>`coalesce(sum(mismatch_count), 0)::int`,
      avgDelayMs: sql<number | null>`avg(extract(epoch from (created_at - client_recorded_at)) * 1000) filter (where client_recorded_at is not null)`,
      maxDelayMs: sql<number | null>`max(extract(epoch from (created_at - client_recorded_at)) * 1000) filter (where client_recorded_at is not null)`,
    })
    .from(syncOperations)
    .where(gte(syncOperations.lastReceivedAt, since));
  const [dv] = await db
    .select({
      devices: sql<number>`count(*)::int`,
      queued: sql<number>`coalesce(sum(queue_size), 0)::int`,
      largestQueue: sql<number>`coalesce(max(queue_size), 0)::int`,
      oldestPendingAt: sql<string | null>`min(oldest_pending_at) filter (where queue_size > 0)`,
      outdated: sql<number>`count(*) filter (where protocol_version <> ${SYNC_PROTOCOL})::int`,
    })
    .from(syncDevices)
    .where(gte(syncDevices.lastSeenAt, since));
  const round = (v: number | null | undefined) => (v === null || v === undefined ? null : Math.round(Number(v)));
  return {
    operations: o?.total ?? 0,
    applied: o?.applied ?? 0,
    rejected: o?.rejected ?? 0,
    conflictRate: pct(o?.rejected ?? 0, o?.total ?? 0),
    retriedOperations: o?.retried ?? 0,
    retryCount: o?.retries ?? 0,
    idempotencyMismatches: o?.mismatches ?? 0,
    avgSyncDelayMs: round(o?.avgDelayMs),
    maxSyncDelayMs: round(o?.maxDelayMs),
    devices: dv?.devices ?? 0,
    reportedQueueSize: dv?.queued ?? 0,
    largestDeviceQueue: dv?.largestQueue ?? 0,
    oldestPendingAgeMs: dv?.oldestPendingAt ? Date.now() - new Date(dv.oldestPendingAt).getTime() : null,
    outdatedDevices: dv?.outdated ?? 0,
  };
}

/** Thresholds for the sync alerts (§50). */
export const SYNC_ALERTS = {
  /** Queue size and age thresholds are platform settings (alert_sync_large_queue, alert_sync_oldest_pending_hours). */
  repeatedFailures: 5,
  conflictRate: 0.2,
  conflictMinVolume: 20,
  duplicateDeliveries: 3,
} as const;

export type Alert = { id: string; severity: "critical" | "warning"; value: number };

/**
 * Alert rules (§59). Thresholds avoid paging on normal user errors (a single
 * declined card, one bad webhook): they need volume or persistence.
 */
export async function evaluateAlerts(db: Db, actor: Actor): Promise<Alert[]> {
  requireAdminPermission(actor, "health.view");
  const hour = new Date(Date.now() - 3_600_000);
  const alerts: Alert[] = [];
  const [p] = await db
    .select({
      terminal: sql<number>`count(*) filter (where status in ('succeeded','refunded','failed','cancelled','expired'))::int`,
      failed: sql<number>`count(*) filter (where status in ('failed','cancelled','expired'))::int`,
      review: sql<number>`count(*) filter (where ledger_status = 'needs_review')::int`,
    })
    .from(payments)
    .where(gte(payments.updatedAt, hour));
  if ((p?.terminal ?? 0) >= 10 && (p?.failed ?? 0) / (p?.terminal ?? 1) > 0.3) alerts.push({ id: "payment_failure_spike", severity: "critical", value: p!.failed });
  if ((p?.review ?? 0) > 0) alerts.push({ id: "payment_needs_review", severity: "critical", value: p!.review });
  const [w] = await db.select({ n: sql<number>`count(*)::int` }).from(paymentWebhooks).where(and(eq(paymentWebhooks.outcome, "rejected"), gte(paymentWebhooks.receivedAt, hour)));
  if ((w?.n ?? 0) >= 5) alerts.push({ id: "webhook_rejections", severity: "warning", value: w!.n });
  if (counter("webhook_duplicates") >= 20) alerts.push({ id: "webhook_duplicates", severity: "warning", value: counter("webhook_duplicates") });
  const [r] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(paymentReconciliationFindings)
    .where(and(eq(paymentReconciliationFindings.result, "mismatch"), gte(paymentReconciliationFindings.createdAt, new Date(Date.now() - 24 * 3_600_000))));
  if ((r?.n ?? 0) > 0) alerts.push({ id: "reconciliation_mismatch", severity: "critical", value: r!.n });
  const [n] = await db
    .select({
      failed: sql<number>`count(*) filter (where status = 'failed' or (status = 'skipped' and last_error = 'provider_unavailable'))::int`,
      ok: sql<number>`count(*) filter (where status in ('sent','delivered'))::int`,
      backlog: sql<number>`count(*) filter (where status in ('queued','retrying','processing') and created_at < now() - interval '10 minutes')::int`,
    })
    .from(notifications)
    .where(gte(notifications.createdAt, hour));
  if ((n?.failed ?? 0) >= 5 && (n?.ok ?? 0) === 0) alerts.push({ id: "notification_provider_outage", severity: "critical", value: n!.failed });
  if ((n?.backlog ?? 0) >= 50) alerts.push({ id: "notification_backlog", severity: "warning", value: n!.backlog });
  const [stuck] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(payments)
    .where(and(inArray(payments.status, ["initiated", "pending"]), sql`${payments.expiresAt} < now() - interval '15 minutes'`));
  if ((stuck?.n ?? 0) > 0) alerts.push({ id: "payment_expiry_backlog", severity: "warning", value: stuck!.n });

  // Phase 6 §50: offline sync. Merchants never see these; the sync screen
  // tells them only what they can act on.
  const day = new Date(Date.now() - 24 * 3_600_000);
  const largeQueue = await getSetting(db, "alert_sync_large_queue");
  const oldestHours = await getSetting(db, "alert_sync_oldest_pending_hours");
  const [q] = await db
    .select({
      large: sql<number>`count(*) filter (where queue_size >= ${largeQueue})::int`,
      old: sql<number>`count(*) filter (where queue_size > 0 and oldest_pending_at < now() - make_interval(hours => ${oldestHours}))::int`,
      outdated: sql<number>`count(*) filter (where protocol_version <> ${SYNC_PROTOCOL})::int`,
    })
    .from(syncDevices)
    .where(gte(syncDevices.lastSeenAt, day));
  if ((q?.large ?? 0) > 0) alerts.push({ id: "sync_large_queue", severity: "warning", value: q!.large });
  if ((q?.old ?? 0) > 0) alerts.push({ id: "sync_oldest_pending", severity: "critical", value: q!.old });
  if ((q?.outdated ?? 0) > 0) alerts.push({ id: "sync_version_mismatch", severity: "warning", value: q!.outdated });
  const [so] = await db
    .select({
      total: sql<number>`count(*)::int`,
      rejected: sql<number>`count(*) filter (where status = 'rejected')::int`,
      repeated: sql<number>`count(*) filter (where status = 'rejected' and receive_count >= ${SYNC_ALERTS.repeatedFailures} and kind <> 'createCustomer')::int`,
      mismatch: sql<number>`count(*) filter (where mismatch_count > 0)::int`,
      duplicates: sql<number>`count(*) filter (where status = 'applied' and receive_count >= ${SYNC_ALERTS.duplicateDeliveries})::int`,
    })
    .from(syncOperations)
    .where(gte(syncOperations.lastReceivedAt, hour));
  if ((so?.repeated ?? 0) > 0) alerts.push({ id: "sync_repeated_financial_failures", severity: "critical", value: so!.repeated });
  if ((so?.total ?? 0) >= SYNC_ALERTS.conflictMinVolume && (so?.rejected ?? 0) / (so?.total ?? 1) > SYNC_ALERTS.conflictRate) {
    alerts.push({ id: "sync_conflict_rate", severity: "warning", value: so!.rejected });
  }
  if ((so?.mismatch ?? 0) > 0) alerts.push({ id: "sync_idempotency_conflicts", severity: "critical", value: so!.mismatch });
  if ((so?.duplicates ?? 0) > 0) alerts.push({ id: "sync_unexpected_duplicates", severity: "warning", value: so!.duplicates });

  // Phase 7 §48: system outage and security incidents.
  const api = requestStats();
  if (api.requests >= 20 && (api.errorRate ?? 0) >= 10) alerts.push({ id: "system_outage", severity: "critical", value: api.errorRate! });
  const [sec] = await db
    .select({
      failedLogins: sql<number>`count(*) filter (where action = 'auth.login_failed')::int`,
      adminDenied: sql<number>`count(*) filter (where action in ('admin.denied', 'admin.step_up_failed'))::int`,
    })
    .from(auditLogs)
    .where(gte(auditLogs.createdAt, hour));
  if ((sec?.failedLogins ?? 0) >= 30) alerts.push({ id: "security_failed_logins", severity: "warning", value: sec!.failedLogins });
  if ((sec?.adminDenied ?? 0) >= 10) alerts.push({ id: "security_admin_denials", severity: "critical", value: sec!.adminDenied });
  return alerts;
}

/** Admin sync diagnostics (Phase 6 §51): operation / device lookup. Read only. */
export async function adminSyncOperations(db: Db, actor: Actor, q: { operationId?: string; deviceId?: string; shopId?: string; status?: string; limit?: number }) {
  requireAdminPermission(actor, "sync.view");
  const where = and(
    q.operationId ? eq(syncOperations.operationId, q.operationId) : undefined,
    q.deviceId ? eq(syncOperations.deviceId, q.deviceId) : undefined,
    q.shopId ? eq(syncOperations.shopId, q.shopId) : undefined,
    q.status ? eq(syncOperations.status, q.status) : undefined,
  );
  return db.select().from(syncOperations).where(where).orderBy(desc(syncOperations.lastReceivedAt)).limit(Math.min(q.limit ?? 50, 200));
}

export async function adminSyncDevices(db: Db, actor: Actor, q: { deviceId?: string; shopId?: string; limit?: number }) {
  requireAdminPermission(actor, "sync.view");
  const where = and(q.deviceId ? eq(syncDevices.deviceId, q.deviceId) : undefined, q.shopId ? eq(syncDevices.shopId, q.shopId) : undefined);
  return db.select().from(syncDevices).where(where).orderBy(desc(syncDevices.queueSize), desc(syncDevices.lastSeenAt)).limit(Math.min(q.limit ?? 50, 200));
}
