import "server-only";
import { and, desc, eq, gte, inArray, lt, or, sql, type SQL } from "drizzle-orm";
import type { Db } from "../db/client";
import { auditLogs, customers, notifications, paymentReconciliationFindings, payments, rateLimits, sessions, shops, users } from "../db/schema";
import { AppError } from "../errors";
import type { Actor } from "../auth/context";
import { retryNotification } from "../domain/notifications";
import { configuredChannels } from "@/integrations/messaging/channels";
import { adminAudit, authorizeAdmin, requireAdminPermission, requireReason } from "./core";
import { getSetting } from "./settings";
import { ADMIN_PAGE, dayRange, decodeCursor, encodeCursor, maskPhone } from "./util";

const UUID = /^[0-9a-f-]{36}$/;

// ---------------------------------------------------------------- payments (§33–34)

/** Status groups shown on the payment operations page; each payment is in exactly one. */
export const PAYMENT_GROUPS = {
  succeeded: ["succeeded"],
  pending: ["initiated", "pending", "processing"],
  failed: ["failed", "expired"],
  cancelled: ["cancelled"],
  refunded: ["refunded"],
} as const;

export async function paymentOperations(db: Db, actor: Actor, q: { status?: string; provider?: string; shopId?: string; from?: string; to?: string; cursor?: string | null }) {
  requireAdminPermission(actor, "payment.view");
  const tz = await getSetting(db, "reporting_timezone");
  const range = dayRange(q.from, q.to, tz);
  const scope: SQL[] = [];
  if (q.shopId && UUID.test(q.shopId)) scope.push(eq(payments.shopId, q.shopId));
  if (q.provider) scope.push(eq(payments.provider, q.provider.slice(0, 40)));
  if (range.start) scope.push(gte(payments.createdAt, range.start));
  if (range.end) scope.push(lt(payments.createdAt, range.end));
  const [c] = await db
    .select({
      succeeded: sql<number>`count(*) filter (where status = 'succeeded')::int`,
      pending: sql<number>`count(*) filter (where status in ('initiated','pending','processing'))::int`,
      failed: sql<number>`count(*) filter (where status in ('failed','expired'))::int`,
      cancelled: sql<number>`count(*) filter (where status = 'cancelled')::int`,
      refunded: sql<number>`count(*) filter (where status = 'refunded')::int`,
      // Reconciled: provider money that is in the ledger. Unreconciled: provider money that is not (needs review).
      reconciled: sql<number>`count(*) filter (where ledger_status = 'posted')::int`,
      unreconciled: sql<number>`count(*) filter (where ledger_status = 'needs_review')::int`,
    })
    .from(payments)
    .where(scope.length ? and(...scope) : undefined);
  const list: SQL[] = [...scope];
  const group = PAYMENT_GROUPS[q.status as keyof typeof PAYMENT_GROUPS];
  if (group) list.push(inArray(payments.status, [...group]));
  if (q.status === "unreconciled") list.push(eq(payments.ledgerStatus, "needs_review"));
  const cur = decodeCursor(q.cursor);
  if (cur) list.push(or(lt(payments.createdAt, new Date(cur.at)), and(eq(payments.createdAt, new Date(cur.at)), lt(payments.id, cur.id)))!);
  const rows = await db
    .select({ id: payments.id, provider: payments.provider, providerReference: payments.providerReference, status: payments.status, ledgerStatus: payments.ledgerStatus, amountMinor: payments.amountMinor, currency: payments.currency, createdAt: payments.createdAt, shopId: payments.shopId, shopName: shops.name })
    .from(payments)
    .innerJoin(shops, eq(shops.id, payments.shopId))
    .where(list.length ? and(...list) : undefined)
    .orderBy(desc(payments.createdAt), desc(payments.id))
    .limit(ADMIN_PAGE + 1);
  const page = rows.slice(0, ADMIN_PAGE);
  return { timezone: tz, counts: c!, items: page, next: rows.length > ADMIN_PAGE ? encodeCursor(page[page.length - 1]!.createdAt, page[page.length - 1]!.id) : null };
}

export type ReconResult = "MATCH" | "MISMATCH" | "MISSING_PROVIDER_RECORD" | "MISSING_KREDI_RECORD";

/** One finding in the four words of §34; the precise kind stays visible next to it. */
export function classifyFinding(f: { result: string; kind: string; provider: unknown }): ReconResult {
  if (f.result === "match") return "MATCH";
  if (f.kind === "provider_unreachable" || (f.kind === "provider_status" && (f.provider as { found?: boolean })?.found === false)) return "MISSING_PROVIDER_RECORD";
  if (f.kind === "ledger_missing" || f.kind === "ledger_orphan") return "MISSING_KREDI_RECORD";
  return "MISMATCH";
}

/** Findings of the latest (or a given) payment reconciliation run. Read only: reconciliation never repairs. */
export async function reconciliationView(db: Db, actor: Actor, runId?: string) {
  requireAdminPermission(actor, "payment.view");
  const [latest] = runId
    ? [{ runId }]
    : await db.select({ runId: paymentReconciliationFindings.runId }).from(paymentReconciliationFindings).orderBy(desc(paymentReconciliationFindings.createdAt)).limit(1);
  if (!latest) return { runId: null, items: [], summary: { MATCH: 0, MISMATCH: 0, MISSING_PROVIDER_RECORD: 0, MISSING_KREDI_RECORD: 0 } };
  const rows = await db
    .select({ f: paymentReconciliationFindings, p: { providerReference: payments.providerReference, amountMinor: payments.amountMinor, currency: payments.currency, status: payments.status } })
    .from(paymentReconciliationFindings)
    .leftJoin(payments, eq(payments.id, paymentReconciliationFindings.paymentId))
    .where(eq(paymentReconciliationFindings.runId, latest.runId))
    .orderBy(desc(paymentReconciliationFindings.result));
  const items = rows.map(({ f, p }) => {
    const prov = (f.provider ?? {}) as { amountMinor?: number; currency?: string; status?: string; ledgerAmountMinor?: number };
    const kredi = (f.kredi ?? {}) as { amountMinor?: number; status?: string };
    return {
      id: f.id,
      result: classifyFinding(f),
      kind: f.kind,
      paymentId: f.paymentId,
      ledgerTransactionId: f.ledgerTransactionId,
      reference: p?.providerReference ?? null,
      expectedAmountMinor: kredi.amountMinor ?? p?.amountMinor ?? null,
      providerAmountMinor: prov.amountMinor ?? prov.ledgerAmountMinor ?? null,
      currency: prov.currency ?? p?.currency ?? "MAD",
      krediStatus: kredi.status ?? p?.status ?? null,
      providerStatus: prov.status ?? null,
      at: f.createdAt,
    };
  });
  const summary = { MATCH: 0, MISMATCH: 0, MISSING_PROVIDER_RECORD: 0, MISSING_KREDI_RECORD: 0 };
  for (const i of items) summary[i.result] += 1;
  return { runId: latest.runId, items, summary };
}

// ---------------------------------------------------------------- notifications (§35–36)

export const MAX_OPERATOR_RETRIES = 3;

export async function notificationOperations(db: Db, actor: Actor, q: { status?: string; channel?: string; template?: string; shopId?: string; from?: string; to?: string; cursor?: string | null }) {
  requireAdminPermission(actor, "notification.view");
  const tz = await getSetting(db, "reporting_timezone");
  const range = dayRange(q.from, q.to, tz);
  const conds: SQL[] = [];
  const STATUSES = ["queued", "processing", "sent", "delivered", "failed", "retrying", "skipped"] as const;
  if (q.status && (STATUSES as readonly string[]).includes(q.status)) conds.push(eq(notifications.status, q.status as (typeof STATUSES)[number]));
  if (q.channel && ["sms", "whatsapp", "email", "push"].includes(q.channel)) conds.push(eq(notifications.channel, q.channel as "sms"));
  if (q.template) conds.push(eq(notifications.template, q.template.slice(0, 60)));
  if (q.shopId && UUID.test(q.shopId)) conds.push(eq(notifications.shopId, q.shopId));
  if (range.start) conds.push(gte(notifications.createdAt, range.start));
  if (range.end) conds.push(lt(notifications.createdAt, range.end));
  const [c] = await db
    .select({
      queued: sql<number>`count(*) filter (where status = 'queued')::int`,
      processing: sql<number>`count(*) filter (where status = 'processing')::int`,
      sent: sql<number>`count(*) filter (where status = 'sent')::int`,
      delivered: sql<number>`count(*) filter (where status = 'delivered')::int`,
      failed: sql<number>`count(*) filter (where status = 'failed')::int`,
      retrying: sql<number>`count(*) filter (where status = 'retrying')::int`,
      skipped: sql<number>`count(*) filter (where status = 'skipped')::int`,
    })
    .from(notifications)
    .where(range.start || range.end ? and(...[range.start ? gte(notifications.createdAt, range.start) : undefined, range.end ? lt(notifications.createdAt, range.end) : undefined].filter(Boolean) as SQL[]) : undefined);
  const cur = decodeCursor(q.cursor);
  if (cur) conds.push(or(lt(notifications.createdAt, new Date(cur.at)), and(eq(notifications.createdAt, new Date(cur.at)), lt(notifications.id, cur.id)))!);
  const rows = await db
    .select({ id: notifications.id, template: notifications.template, channel: notifications.channel, locale: notifications.locale, status: notifications.status, attempts: notifications.attempts, lastError: notifications.lastError, recipientPhone: notifications.recipientPhone, createdAt: notifications.createdAt, shopId: notifications.shopId, shopName: shops.name })
    .from(notifications)
    .leftJoin(shops, eq(shops.id, notifications.shopId))
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(notifications.createdAt), desc(notifications.id))
    .limit(ADMIN_PAGE + 1);
  const page = rows.slice(0, ADMIN_PAGE);
  return {
    timezone: tz,
    counts: c!,
    configuredChannels: configuredChannels(),
    items: page.map((r) => ({ ...r, recipientPhone: maskPhone(r.recipientPhone, actor.adminRole), retryable: r.status === "failed" || (r.status === "skipped" && r.lastError !== "opted_out") })),
    next: rows.length > ADMIN_PAGE ? encodeCursor(page[page.length - 1]!.createdAt, page[page.length - 1]!.id) : null,
  };
}

/**
 * Operator retry (§36): never for an opted-out recipient, never on a channel
 * with no configured provider, at most MAX_OPERATOR_RETRIES times per
 * message; each run of the worker still applies its own attempt limit.
 */
export async function retryNotificationAsOperator(db: Db, actor: Actor, id: string, reasonRaw: string) {
  const [n] = await db.select().from(notifications).where(eq(notifications.id, id));
  const admin = await authorizeAdmin(db, actor, "notification.retry", { entityType: "notification", entityId: id, shopId: n?.shopId });
  const reason = requireReason(reasonRaw);
  if (!n) throw new AppError("NOT_FOUND");
  const refuse = async (code: string) => {
    await adminAudit(db, admin, { action: "notification.retried", permission: "notification.retry", entityType: "notification", entityId: id, shopId: n.shopId, reason, result: "failed", metadata: { code } });
    throw new AppError("CONFLICT", { reason: code });
  };
  if (n.status !== "failed" && n.status !== "skipped") return refuse("not_failed");
  if (n.lastError === "opted_out") return refuse("opted_out");
  const [person] = await db.select({ smsOptOut: customers.smsOptOut }).from(customers).where(eq(customers.phone, n.recipientPhone));
  if (person?.smsOptOut && n.template !== "account_access_code") return refuse("opted_out");
  if (!configuredChannels().includes(n.channel)) return refuse("provider_unavailable");
  const [prior] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(auditLogs)
    .where(and(eq(auditLogs.action, "notification.retried"), eq(auditLogs.entityId, id), sql`coalesce(${auditLogs.metadata} ->> 'result', 'success') = 'success'`));
  if ((prior?.n ?? 0) >= MAX_OPERATOR_RETRIES) return refuse("retry_limit");
  const r = await retryNotification(db, id);
  if (!r.requeued) return refuse("not_failed");
  await adminAudit(db, admin, { action: "notification.retried", permission: "notification.retry", entityType: "notification", entityId: id, shopId: n.shopId, reason, metadata: { attempt: (prior?.n ?? 0) + 1 } });
  return { id, requeued: true, attempt: (prior?.n ?? 0) + 1 };
}

// ---------------------------------------------------------------- audit viewer (§24–25)

export interface AuditQuery {
  actorUserId?: string;
  actorPhone?: string;
  shopId?: string;
  entityId?: string;
  action?: string;
  role?: string;
  requestId?: string;
  from?: string;
  to?: string;
  cursor?: string | null;
}

/** Read-only by construction: this module has no update or delete, and the table refuses them. */
export async function searchAudit(db: Db, actor: Actor, q: AuditQuery) {
  const admin = await authorizeAdmin(db, actor, "audit.view", { entityType: "audit_log" });
  const tz = await getSetting(db, "reporting_timezone");
  const range = dayRange(q.from, q.to, tz);
  const conds: SQL[] = [];
  if (q.actorUserId && UUID.test(q.actorUserId)) conds.push(eq(auditLogs.actorUserId, q.actorUserId));
  if (q.actorPhone) conds.push(sql`${auditLogs.actorUserId} = (select id from users where phone = ${q.actorPhone.trim()})`);
  if (q.shopId && UUID.test(q.shopId)) conds.push(eq(auditLogs.shopId, q.shopId));
  if (q.entityId) conds.push(eq(auditLogs.entityId, q.entityId.trim().slice(0, 100)));
  if (q.action) conds.push(q.action.endsWith(".") ? sql`${auditLogs.action} like ${`${q.action.replace(/[%_\\]/g, "")}%`}` : eq(auditLogs.action, q.action.slice(0, 60)));
  if (q.role) conds.push(sql`${auditLogs.metadata} ->> 'role' = ${q.role.slice(0, 40)}`);
  if (q.requestId) conds.push(eq(auditLogs.requestId, q.requestId.trim().slice(0, 64)));
  if (range.start) conds.push(gte(auditLogs.createdAt, range.start));
  if (range.end) conds.push(lt(auditLogs.createdAt, range.end));
  const cur = decodeCursor(q.cursor);
  if (cur) conds.push(or(lt(auditLogs.createdAt, new Date(cur.at)), and(eq(auditLogs.createdAt, new Date(cur.at)), lt(auditLogs.id, cur.id)))!);
  const rows = await db
    .select({ id: auditLogs.id, action: auditLogs.action, entityType: auditLogs.entityType, entityId: auditLogs.entityId, shopId: auditLogs.shopId, requestId: auditLogs.requestId, metadata: auditLogs.metadata, createdAt: auditLogs.createdAt, actorUserId: auditLogs.actorUserId, actorName: users.name, actorPhone: users.phone })
    .from(auditLogs)
    .leftJoin(users, eq(users.id, auditLogs.actorUserId))
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id))
    .limit(ADMIN_PAGE + 1);
  const page = rows.slice(0, ADMIN_PAGE);
  await adminAudit(db, admin, { action: "admin.viewed", permission: "audit.view", entityType: "audit_log", metadata: { filters: Object.fromEntries(Object.entries(q).filter(([k, v]) => v && k !== "cursor")) } });
  return {
    timezone: tz,
    items: page.map((r) => ({ ...r, actorPhone: maskPhone(r.actorPhone, admin.adminRole), result: (r.metadata as { result?: string }).result ?? null, reason: (r.metadata as { reason?: string }).reason ?? null })),
    next: rows.length > ADMIN_PAGE ? encodeCursor(page[page.length - 1]!.createdAt, page[page.length - 1]!.id) : null,
  };
}

// ---------------------------------------------------------------- security events (§26)

/** Audit actions that are security signals, with the category shown to security staff. */
export const SECURITY_ACTIONS: Record<string, string> = {
  "auth.login_failed": "failed_login",
  "authz.denied": "authorization_failure",
  "admin.denied": "admin_authorization_failure",
  "admin.step_up_failed": "suspicious_authentication",
  "admin.role_granted": "role_change",
  "admin.role_revoked": "role_change",
  "admin.flag_changed": "configuration_change",
  "admin.setting_changed": "configuration_change",
  "admin.merchant_status_changed": "merchant_suspension",
  "admin.staff_status_changed": "staff_disablement",
  "qr.rejected": "possible_abuse",
  "payment.webhook_rejected": "webhook_security_failure",
  "transaction.rejected": "rejected_operation",
};

export async function securityEvents(db: Db, actor: Actor, q: { category?: string; from?: string; to?: string; cursor?: string | null }) {
  const admin = await authorizeAdmin(db, actor, "security.view", { entityType: "security_events" });
  const tz = await getSetting(db, "reporting_timezone");
  const range = dayRange(q.from, q.to, tz);
  const actions = Object.entries(SECURITY_ACTIONS).filter(([, c]) => !q.category || c === q.category).map(([a]) => a);
  const conds: SQL[] = [inArray(auditLogs.action, actions.length ? actions : ["__none__"])];
  if (range.start) conds.push(gte(auditLogs.createdAt, range.start));
  if (range.end) conds.push(lt(auditLogs.createdAt, range.end));
  const cur = decodeCursor(q.cursor);
  if (cur) conds.push(or(lt(auditLogs.createdAt, new Date(cur.at)), and(eq(auditLogs.createdAt, new Date(cur.at)), lt(auditLogs.id, cur.id)))!);
  const rows = await db
    .select({ id: auditLogs.id, action: auditLogs.action, entityType: auditLogs.entityType, entityId: auditLogs.entityId, shopId: auditLogs.shopId, metadata: auditLogs.metadata, createdAt: auditLogs.createdAt, actorName: users.name })
    .from(auditLogs)
    .leftJoin(users, eq(users.id, auditLogs.actorUserId))
    .where(and(...conds))
    .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id))
    .limit(ADMIN_PAGE + 1);
  const page = rows.slice(0, ADMIN_PAGE);
  // Repeated API abuse: rate-limit buckets that filled up in the last hour.
  const abuse = await db
    .select({ bucket: sql<string>`split_part(${rateLimits.bucket}, ':', 1)`, hits: sql<number>`count(*)::int` })
    .from(rateLimits)
    .where(gte(rateLimits.createdAt, new Date(Date.now() - 3_600_000)))
    .groupBy(sql`split_part(${rateLimits.bucket}, ':', 1)`);
  // Session anomalies: admin sessions open from more than one address in 24 h.
  const anomalies = await db
    .select({ userId: sessions.userId, name: users.name, ips: sql<number>`count(distinct ${sessions.ip})::int`, sessions: sql<number>`count(*)::int` })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(gte(sessions.createdAt, new Date(Date.now() - 24 * 3_600_000)), sql`${sessions.userId} in (select user_id from platform_admins where status = 'active')`))
    .groupBy(sessions.userId, users.name)
    .having(sql`count(distinct ${sessions.ip}) > 1`);
  await adminAudit(db, admin, { action: "admin.viewed", permission: "security.view", entityType: "security_events" });
  return {
    timezone: tz,
    items: page.map((r) => ({ ...r, category: SECURITY_ACTIONS[r.action] ?? "other" })),
    next: rows.length > ADMIN_PAGE ? encodeCursor(page[page.length - 1]!.createdAt, page[page.length - 1]!.id) : null,
    rateLimitHits: abuse,
    sessionAnomalies: anomalies,
  };
}
