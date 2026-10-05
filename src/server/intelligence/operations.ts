import "server-only";
import { and, desc, eq, gte, inArray, isNotNull, ne, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import {
  incidents,
  merchantSubscriptions,
  notifications,
  paymentReconciliationFindings,
  paymentWebhooks,
  payments,
  subscriptionPlans,
  supportCaseEvents,
  supportCases,
  syncDevices,
  syncOperations,
} from "../db/schema";
import { AppError } from "../errors";
import type { Actor } from "../auth/context";
import { requireAdminPermission } from "../admin/core";
import { requestStats } from "../metrics";
import { RECON_EXPLAIN } from "./anomalies";

/**
 * Operational intelligence (Phase 12 §19–§29). Deterministic summaries over
 * the operational tables. Grouping keys never include personal data: shop
 * ids, app versions, error codes, providers, channels.
 */
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

// ---------------------------------------------------------------- error clusters (§21–§22)

export interface ErrorCluster {
  source: "sync" | "notification" | "payment" | "webhook" | "api";
  key: string;
  count: number;
  shops: number;
  firstSeen: string | null;
  lastSeen: string | null;
  /** Feature / version / channel / provider breakdowns where the data has them. */
  dims: Record<string, unknown>;
}

export async function errorClusters(db: Db, actor: Actor, opts: { hours?: number; now?: Date } = {}): Promise<ErrorCluster[]> {
  requireAdminPermission(actor, "intelligence.view");
  const now = opts.now ?? new Date();
  const since = new Date(now.getTime() - (opts.hours ?? 24) * HOUR);
  const [sync, notif, pay, hooks] = await Promise.all([
    db
      .select({
        code: syncOperations.errorCode,
        kind: syncOperations.kind,
        count: sql<number>`count(*)::int`,
        shops: sql<number>`count(distinct ${syncOperations.shopId})::int`,
        versions: sql<string[]>`array_agg(distinct ${syncDevices.appVersion})`,
        first: sql<string>`min(${syncOperations.firstReceivedAt})`,
        last: sql<string>`max(${syncOperations.lastReceivedAt})`,
      })
      .from(syncOperations)
      .leftJoin(syncDevices, and(eq(syncDevices.deviceId, syncOperations.deviceId), eq(syncDevices.shopId, syncOperations.shopId)))
      .where(and(eq(syncOperations.status, "rejected"), gte(syncOperations.lastReceivedAt, since)))
      .groupBy(syncOperations.errorCode, syncOperations.kind),
    db
      .select({
        err: notifications.lastError,
        channel: notifications.channel,
        template: notifications.template,
        count: sql<number>`count(*)::int`,
        shops: sql<number>`count(distinct ${notifications.shopId})::int`,
        first: sql<string>`min(${notifications.createdAt})`,
        last: sql<string>`max(${notifications.createdAt})`,
      })
      .from(notifications)
      .where(and(eq(notifications.status, "failed"), gte(notifications.createdAt, since)))
      .groupBy(notifications.lastError, notifications.channel, notifications.template),
    db
      .select({
        reason: payments.failureReason,
        provider: payments.provider,
        status: payments.status,
        count: sql<number>`count(*)::int`,
        shops: sql<number>`count(distinct ${payments.shopId})::int`,
        first: sql<string>`min(${payments.updatedAt})`,
        last: sql<string>`max(${payments.updatedAt})`,
      })
      .from(payments)
      .where(and(inArray(payments.status, ["failed", "cancelled", "expired"]), gte(payments.updatedAt, since)))
      .groupBy(payments.failureReason, payments.provider, payments.status),
    db
      .select({
        reason: paymentWebhooks.rejectReason,
        provider: paymentWebhooks.provider,
        count: sql<number>`count(*)::int`,
        first: sql<string>`min(${paymentWebhooks.receivedAt})`,
        last: sql<string>`max(${paymentWebhooks.receivedAt})`,
      })
      .from(paymentWebhooks)
      .where(and(eq(paymentWebhooks.outcome, "rejected"), gte(paymentWebhooks.receivedAt, since)))
      .groupBy(paymentWebhooks.rejectReason, paymentWebhooks.provider),
  ]);
  const out: ErrorCluster[] = [
    ...sync.map((r) => ({ source: "sync" as const, key: `${r.kind}:${r.code ?? "unknown"}`, count: r.count, shops: r.shops, firstSeen: r.first, lastSeen: r.last, dims: { feature: r.kind, code: r.code, appVersions: (r.versions ?? []).filter(Boolean) } })),
    ...notif.map((r) => ({ source: "notification" as const, key: `${r.channel}:${r.err ?? "unknown"}`, count: r.count, shops: r.shops, firstSeen: r.first, lastSeen: r.last, dims: { channel: r.channel, template: r.template, error: r.err } })),
    ...pay.map((r) => ({ source: "payment" as const, key: `${r.provider}:${r.status}:${r.reason ?? "unknown"}`, count: r.count, shops: r.shops, firstSeen: r.first, lastSeen: r.last, dims: { provider: r.provider, status: r.status, reason: r.reason } })),
    ...hooks.map((r) => ({ source: "webhook" as const, key: `${r.provider}:${r.reason ?? "unknown"}`, count: r.count, shops: 0, firstSeen: r.first, lastSeen: r.last, dims: { provider: r.provider, reason: r.reason } })),
  ];
  // API 5xx: only the in-process window exists (no per-route store); reported as such.
  const api = requestStats(5 * 60_000, now.getTime());
  if (api.requests && api.errorRate) out.push({ source: "api", key: "http_5xx", count: Math.round((api.errorRate / 100) * api.requests), shops: 0, firstSeen: null, lastSeen: null, dims: { window: "last 5 minutes, this server process", requests: api.requests, errorRatePct: api.errorRate } });
  return out.sort((a, b) => b.count - a.count);
}

// ---------------------------------------------------------------- incident candidates (§21)

const CLUSTER_SERVICE: Record<ErrorCluster["source"], "sync" | "notifications" | "payments" | "api"> = { sync: "sync", notification: "notifications", payment: "payments", webhook: "payments", api: "api" };
export const INCIDENT_CANDIDATE_MIN = { count: 20, shops: 3 } as const;

/**
 * Clusters big or wide enough to deserve a human look, with the open
 * incident they probably belong to. An admin creates the incident (existing
 * incident workflow); nothing is created automatically.
 */
export async function incidentCandidates(db: Db, actor: Actor, opts: { now?: Date } = {}) {
  const clusters = await errorClusters(db, actor, { hours: 1, now: opts.now });
  const open = await db.select({ id: incidents.id, reference: incidents.reference, service: incidents.service, title: incidents.title }).from(incidents).where(ne(incidents.status, "resolved"));
  return clusters
    .filter((c) => c.count >= INCIDENT_CANDIDATE_MIN.count || c.shops >= INCIDENT_CANDIDATE_MIN.shops)
    .map((c) => {
      const service = CLUSTER_SERVICE[c.source];
      const related = open.filter((i) => i.service === service);
      return {
        cluster: c,
        service,
        suggestedSeverity: c.shops >= 20 || c.count >= 200 ? "p2" : "p3",
        suggestedTitle: `${c.source} errors: ${c.key} (${c.count} in the last hour, ${c.shops} shops)`,
        relatedIncidents: related,
      };
    });
}

// ---------------------------------------------------------------- offline intelligence (§23–§24)

export async function offlineIntelligence(db: Db, actor: Actor, opts: { now?: Date } = {}) {
  requireAdminPermission(actor, "intelligence.view");
  const now = opts.now ?? new Date();
  const week = new Date(now.getTime() - 7 * DAY);
  const [longOffline, backlog, conflicts, byVersion] = await Promise.all([
    // Devices whose oldest queued operation is older than 24h: the merchant has been offline (or failing to sync) for a day.
    db
      .select({ shopId: syncDevices.shopId, deviceId: syncDevices.deviceId, appVersion: syncDevices.appVersion, queueSize: syncDevices.queueSize, oldestPendingAt: syncDevices.oldestPendingAt, lastSeenAt: syncDevices.lastSeenAt })
      .from(syncDevices)
      .where(and(isNotNull(syncDevices.oldestPendingAt), sql`${syncDevices.oldestPendingAt} < ${new Date(now.getTime() - DAY).toISOString()}::timestamptz`, sql`${syncDevices.queueSize} > 0`))
      .orderBy(syncDevices.oldestPendingAt)
      .limit(50),
    db
      .select({ devices: sql<number>`count(*) filter (where ${syncDevices.queueSize} > 0)::int`, queued: sql<number>`coalesce(sum(${syncDevices.queueSize}), 0)::int`, largest: sql<number>`coalesce(max(${syncDevices.queueSize}), 0)::int` })
      .from(syncDevices)
      .where(gte(syncDevices.lastSeenAt, week)),
    db
      .select({ shopId: syncOperations.shopId, n: sql<number>`count(*)::int`, codes: sql<string[]>`array_agg(distinct ${syncOperations.errorCode})` })
      .from(syncOperations)
      .where(and(eq(syncOperations.status, "rejected"), gte(syncOperations.lastReceivedAt, week)))
      .groupBy(syncOperations.shopId)
      .having(sql`count(*) >= 3`)
      .orderBy(desc(sql`count(*)`))
      .limit(50),
    // Diagnostic only (§24): refusals and retries per app version. Not a predictor, and never used to block a device.
    db
      .select({
        appVersion: syncDevices.appVersion,
        devices: sql<number>`count(distinct ${syncDevices.id})::int`,
        ops: sql<number>`count(${syncOperations.id})::int`,
        refused: sql<number>`count(${syncOperations.id}) filter (where ${syncOperations.status} = 'rejected')::int`,
        retried: sql<number>`count(${syncOperations.id}) filter (where ${syncOperations.receiveCount} > 1)::int`,
      })
      .from(syncDevices)
      .leftJoin(syncOperations, and(eq(syncOperations.deviceId, syncDevices.deviceId), eq(syncOperations.shopId, syncDevices.shopId), gte(syncOperations.lastReceivedAt, week)))
      .where(gte(syncDevices.lastSeenAt, week))
      .groupBy(syncDevices.appVersion),
  ]);
  return {
    longOffline: longOffline.map((d) => ({ ...d, offlineHours: d.oldestPendingAt ? Math.floor((now.getTime() - d.oldestPendingAt.getTime()) / HOUR) : null })),
    backlog: backlog[0] ?? { devices: 0, queued: 0, largest: 0 },
    repeatedConflicts: conflicts,
    byVersion: byVersion.map((v) => ({ ...v, refusalRatePct: v.ops ? Math.round((v.refused / v.ops) * 1000) / 10 : null })),
    note: "Working offline is normal. These lists help support find stuck devices; they never block offline work and never discard queued operations.",
  };
}

// ---------------------------------------------------------------- payments & reconciliation (§25–§26)

export async function paymentIntelligence(db: Db, actor: Actor, opts: { now?: Date } = {}) {
  requireAdminPermission(actor, "intelligence.view");
  const now = opts.now ?? new Date();
  const day = new Date(now.getTime() - DAY);
  const week = new Date(now.getTime() - 8 * DAY);
  const providers = await db
    .select({
      provider: payments.provider,
      done24: sql<number>`count(*) filter (where ${payments.updatedAt} >= ${day.toISOString()}::timestamptz and ${payments.status} in ('succeeded','refunded','failed','cancelled','expired'))::int`,
      failed24: sql<number>`count(*) filter (where ${payments.updatedAt} >= ${day.toISOString()}::timestamptz and ${payments.status} in ('failed','cancelled','expired'))::int`,
      done7: sql<number>`count(*) filter (where ${payments.updatedAt} < ${day.toISOString()}::timestamptz and ${payments.status} in ('succeeded','refunded','failed','cancelled','expired'))::int`,
      failed7: sql<number>`count(*) filter (where ${payments.updatedAt} < ${day.toISOString()}::timestamptz and ${payments.status} in ('failed','cancelled','expired'))::int`,
      p50Sec: sql<number | null>`percentile_cont(0.5) within group (order by extract(epoch from ${payments.succeededAt} - ${payments.createdAt})) filter (where ${payments.succeededAt} is not null and ${payments.updatedAt} >= ${day.toISOString()}::timestamptz)`,
      p95Sec: sql<number | null>`percentile_cont(0.95) within group (order by extract(epoch from ${payments.succeededAt} - ${payments.createdAt})) filter (where ${payments.succeededAt} is not null and ${payments.updatedAt} >= ${day.toISOString()}::timestamptz)`,
      needsReview: sql<number>`count(*) filter (where ${payments.ledgerStatus} = 'needs_review')::int`,
    })
    .from(payments)
    .where(gte(payments.updatedAt, week))
    .groupBy(payments.provider);
  const hooks = await db
    .select({
      provider: paymentWebhooks.provider,
      total: sql<number>`count(*)::int`,
      rejected: sql<number>`count(*) filter (where ${paymentWebhooks.outcome} = 'rejected')::int`,
      duplicate: sql<number>`count(*) filter (where ${paymentWebhooks.outcome} = 'duplicate')::int`,
      p95Ms: sql<number | null>`percentile_cont(0.95) within group (order by ${paymentWebhooks.processingMs})`,
    })
    .from(paymentWebhooks)
    .where(gte(paymentWebhooks.receivedAt, day))
    .groupBy(paymentWebhooks.provider);
  const rate = (f: number, n: number) => (n ? Math.round((f / n) * 1000) / 10 : null);
  return {
    providers: providers.map((p) => ({
      provider: p.provider,
      last24h: { completed: p.done24, failed: p.failed24, failureRatePct: rate(p.failed24, p.done24), p50ConfirmSec: p.p50Sec === null ? null : Math.round(Number(p.p50Sec)), p95ConfirmSec: p.p95Sec === null ? null : Math.round(Number(p.p95Sec)) },
      previous7d: { completed: p.done7, failed: p.failed7, failureRatePct: rate(p.failed7, p.done7) },
      needsReview: p.needsReview,
    })),
    webhooks: hooks.map((h) => ({ ...h, p95Ms: h.p95Ms === null ? null : Math.round(Number(h.p95Ms)) })),
    note: "Payment verification is the provider check and signed webhooks. These figures only help people prioritise.",
  };
}

const RECON_PRIORITY: Record<string, number> = { provider_amount: 1, provider_currency: 1, ledger_missing: 1, ledger_amount: 2, provider_status: 2, ledger_orphan: 3, provider_unreachable: 4 };

/** Mismatches in investigation order, each with its plain-language explanation. Duplicate webhooks are listed separately. */
export async function reconciliationIntelligence(db: Db, actor: Actor, opts: { now?: Date } = {}) {
  requireAdminPermission(actor, "intelligence.view");
  const since = new Date((opts.now ?? new Date()).getTime() - 7 * DAY);
  const findings = await db
    .select({ id: paymentReconciliationFindings.id, kind: paymentReconciliationFindings.kind, paymentId: paymentReconciliationFindings.paymentId, ledgerTransactionId: paymentReconciliationFindings.ledgerTransactionId, kredi: paymentReconciliationFindings.kredi, provider: paymentReconciliationFindings.provider, createdAt: paymentReconciliationFindings.createdAt })
    .from(paymentReconciliationFindings)
    .where(and(eq(paymentReconciliationFindings.result, "mismatch"), gte(paymentReconciliationFindings.createdAt, since)))
    .orderBy(desc(paymentReconciliationFindings.createdAt))
    .limit(500);
  const dupHooks = await db
    .select({ provider: paymentWebhooks.provider, paymentId: paymentWebhooks.paymentId, n: sql<number>`count(*)::int` })
    .from(paymentWebhooks)
    .where(and(eq(paymentWebhooks.outcome, "duplicate"), gte(paymentWebhooks.receivedAt, since)))
    .groupBy(paymentWebhooks.provider, paymentWebhooks.paymentId)
    .orderBy(desc(sql`count(*)`))
    .limit(50);
  return {
    queue: findings
      .map((f) => ({ ...f, priority: RECON_PRIORITY[f.kind] ?? 5, explanation: RECON_EXPLAIN[f.kind] ?? "KREDI and the provider disagree." }))
      .sort((a, b) => a.priority - b.priority || b.createdAt.getTime() - a.createdAt.getTime()),
    duplicateWebhooks: dupHooks,
    note: "Order only. The reconciliation engine decides MATCH / MISMATCH; money is corrected only through a two-person correction.",
  };
}

// ---------------------------------------------------------------- billing & revenue (§27–§29)

export async function billingIntelligence(db: Db, actor: Actor, opts: { now?: Date } = {}) {
  requireAdminPermission(actor, "intelligence.view");
  const now = opts.now ?? new Date();
  const soon = new Date(now.getTime() + 7 * DAY);
  const [counts, trialsEnding, pastDue] = await Promise.all([
    db.select({ status: merchantSubscriptions.status, n: sql<number>`count(*)::int` }).from(merchantSubscriptions).groupBy(merchantSubscriptions.status),
    db
      .select({ id: merchantSubscriptions.id, merchantId: merchantSubscriptions.merchantId, planId: merchantSubscriptions.planId, trialEndsAt: merchantSubscriptions.trialEndsAt })
      .from(merchantSubscriptions)
      .where(and(eq(merchantSubscriptions.status, "trialing"), sql`${merchantSubscriptions.trialEndsAt} between ${now.toISOString()}::timestamptz and ${soon.toISOString()}::timestamptz`))
      .limit(100),
    db.select({ id: merchantSubscriptions.id, merchantId: merchantSubscriptions.merchantId, planId: merchantSubscriptions.planId, since: merchantSubscriptions.updatedAt }).from(merchantSubscriptions).where(eq(merchantSubscriptions.status, "past_due")).limit(100),
  ]);
  return {
    byStatus: Object.fromEntries(counts.map((c) => [c.status, c.n])),
    renewalRisk: { trialsEndingIn7Days: trialsEnding, pastDue },
    note: "Signals for people. Subscription status changes only through the billing workflow, never from this list.",
  };
}

/**
 * Monthly recurring revenue: ACTUAL months reconstructed from subscription
 * records, and a FORECAST only when at least 3 months of history exist.
 * Methodology: ordinary least-squares line through the actual months;
 * uncertainty: ±2 × residual standard deviation. Forecast values are never
 * written anywhere and never mixed with accounting figures.
 */
export async function revenueForecast(db: Db, actor: Actor, opts: { now?: Date; months?: number; horizon?: number } = {}) {
  requireAdminPermission(actor, "intelligence.view");
  const now = opts.now ?? new Date();
  const months = opts.months ?? 12;
  const horizon = Math.min(opts.horizon ?? 3, 6);
  const subs = await db
    .select({ createdAt: merchantSubscriptions.createdAt, cancelledAt: merchantSubscriptions.cancelledAt, status: merchantSubscriptions.status, trialEndsAt: merchantSubscriptions.trialEndsAt, price: subscriptionPlans.priceMonthlyMinor })
    .from(merchantSubscriptions)
    .innerJoin(subscriptionPlans, eq(subscriptionPlans.id, merchantSubscriptions.planId));
  const monthStart = (y: number, m: number) => new Date(Date.UTC(y, m, 1));
  const actual: { month: string; mrrMinor: number; payingMerchants: number; kind: "ACTUAL" }[] = [];
  for (let i = months - 1; i >= 0; i--) {
    const end = monthStart(now.getUTCFullYear(), now.getUTCMonth() - i + 1);
    const start = monthStart(now.getUTCFullYear(), now.getUTCMonth() - i);
    // Paying at month end: created before, not cancelled before, past any trial, priced.
    const paying = subs.filter((s) => s.createdAt < end && (!s.cancelledAt || s.cancelledAt >= end) && (!s.trialEndsAt || s.trialEndsAt < end) && s.price > 0 && s.status !== "trialing");
    actual.push({ month: start.toISOString().slice(0, 7), mrrMinor: paying.reduce((a, s) => a + s.price, 0), payingMerchants: paying.length, kind: "ACTUAL" });
  }
  const firstWithData = actual.findIndex((a) => a.mrrMinor > 0);
  const history = firstWithData === -1 ? [] : actual.slice(firstWithData);
  const base = {
    actual,
    dataPeriod: history.length ? { from: history[0]!.month, to: history[history.length - 1]!.month, months: history.length } : null,
    methodology: "Ordinary least-squares linear trend over monthly recurring revenue reconstructed from subscription records (created, trial end, cancellation, plan price).",
    assumptions: ["Plan prices stay as they are today.", "Past cancellation and trial-conversion patterns continue.", "No billing payment data exists yet: revenue is contracted MRR, not cash collected."],
  };
  if (history.length < 3) {
    return { ...base, forecast: [] as { month: string; mrrMinor: number; lowMinor: number; highMinor: number; kind: "FORECAST" }[], forecastPeriod: null, uncertainty: null, status: "INSUFFICIENT_DATA" as const };
  }
  const n = history.length;
  const xs = history.map((_, i) => i);
  const ys = history.map((h) => h.mrrMinor);
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  const sxx = xs.reduce((a, x) => a + (x - mx) ** 2, 0);
  const slope = sxx ? xs.reduce((a, x, i) => a + (x - mx) * (ys[i]! - my), 0) / sxx : 0;
  const intercept = my - slope * mx;
  const resid = ys.map((y, i) => y - (intercept + slope * xs[i]!));
  const sd = Math.sqrt(resid.reduce((a, r) => a + r * r, 0) / Math.max(1, n - 2));
  const forecast = Array.from({ length: horizon }, (_, k) => {
    const x = n + k;
    const v = Math.max(0, Math.round(intercept + slope * x));
    const d = monthStart(now.getUTCFullYear(), now.getUTCMonth() + k + 1);
    return { month: d.toISOString().slice(0, 7), mrrMinor: v, lowMinor: Math.max(0, Math.round(v - 2 * sd)), highMinor: Math.round(v + 2 * sd), kind: "FORECAST" as const };
  });
  return {
    ...base,
    forecast,
    forecastPeriod: { from: forecast[0]!.month, to: forecast[forecast.length - 1]!.month },
    uncertainty: { method: "±2 × residual standard deviation of the fit", residualSdMinor: Math.round(sd) },
    status: "FORECAST" as const,
  };
}

// ---------------------------------------------------------------- support intelligence (§19–§20)

type Category = (typeof supportCases.$inferSelect)["category"];
type Priority = (typeof supportCases.$inferSelect)["priority"];

/** Keyword rules per category, in English, French, Arabic and common Darija/Latin spellings. */
const CATEGORY_RULES: [Category, RegExp][] = [
  ["account_access", /\b(otp|code|login|log in|connexion|connecter|mot de passe|sms code|compte bloqu|blocked)\b|الدخول|الرمز|كود/i],
  ["payment_issue", /\b(payment|paiement|payé|paye|card|carte|refund|rembours|cmi|wallet)\b|الأداء|خلص|بطاقة/i],
  ["sync_issue", /\b(sync|synchro|offline|hors ligne|pending|en attente|queue|réseau|network)\b|مزامنة|بدون انترنت/i],
  ["notification_issue", /\b(sms|whatsapp|message|notification|rappel|reminder)\b|رسالة|تذكير/i],
  ["transaction_issue", /\b(credit|crédit|balance|solde|transaction|montant|amount|wrong|erreur|reversal|annul)\b|كريدي|الرصيد|المبلغ/i],
  ["dispute", /\b(dispute|contest|litige|not mine|pas moi)\b|نزاع|ماشي ديالي/i],
  ["merchant_account", /\b(suspend|subscription|abonnement|staff|employé|shop|boutique)\b|الاشتراك|المحل/i],
];
const URGENT = /\b(money (is )?missing|argent disparu|double (debit|prélèvement)|charged twice|fraud|fraude|vol|stolen)\b|سرقة|احتيال/i;

/** Removes things that must never be shown or sent onwards: phone numbers, OTP-like codes, long tokens, emails. */
export function redact(text: string): string {
  return text
    .replace(/\+?\d[\d\s-]{7,}\d/g, "[phone]")
    .replace(/\b\d{4,8}\b/g, "[number]")
    .replace(/\b[A-Za-z0-9_-]{24,}\b/g, "[token]")
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, "[email]");
}

export function classifySupportText(text: string): { category: Category | null; priority: Priority; matched: string[] } {
  const matched = CATEGORY_RULES.filter(([, re]) => re.test(text)).map(([c]) => c);
  return { category: matched[0] ?? null, priority: URGENT.test(text) ? "urgent" : matched.includes("payment_issue") || matched.includes("transaction_issue") ? "high" : "normal", matched };
}

const NEXT_STEP: Record<Category, string> = {
  account_access: "Check OTP requests and lockouts for the user in the audit log (no codes are stored or shown).",
  transaction_issue: "Open the linked transaction and the account's ledger history; corrections go through a two-person approval.",
  payment_issue: "Open the payment: attempts, provider events and the last reconciliation finding.",
  notification_issue: "Open the notification: delivery attempts, provider error and the customer's opt-out state.",
  sync_issue: "Open the sync operation: error code, app version and receive count; retry keeps the same idempotency key.",
  dispute: "Read the dispute and the disputed transaction; the merchant answers it, KREDI does not decide it.",
  merchant_account: "Check the merchant's status history and subscription in the merchant page.",
  other: "Read the timeline and link the case to the record it is about.",
};

/**
 * Case assistant view (§20): a summary built from the case's structured
 * links and timeline, related operations, likely duplicates and related open
 * incidents. Text from the case is redacted and treated as data. Suggestions
 * only: closing, re-prioritising or re-categorising remains a person's
 * action through the normal case update (serious cases are never closed
 * automatically).
 */
export async function supportCaseIntelligence(db: Db, actor: Actor, caseId: string) {
  requireAdminPermission(actor, "support.view");
  const [c] = await db.select().from(supportCases).where(eq(supportCases.id, caseId));
  if (!c) throw new AppError("NOT_FOUND");
  const events = await db.select({ kind: supportCaseEvents.kind, body: supportCaseEvents.body, at: supportCaseEvents.createdAt }).from(supportCaseEvents).where(eq(supportCaseEvents.caseId, caseId)).orderBy(supportCaseEvents.createdAt).limit(50);
  const text = [c.subject, ...events.map((e) => e.body ?? "")].join("\n");
  const suggestion = classifySupportText(text);

  const relevant: { type: string; id: string; facts: Record<string, unknown> }[] = [];
  if (c.syncOperationId) {
    const [s] = await db.select({ operationId: syncOperations.operationId, kind: syncOperations.kind, status: syncOperations.status, errorCode: syncOperations.errorCode, receiveCount: syncOperations.receiveCount }).from(syncOperations).where(eq(syncOperations.id, c.syncOperationId));
    if (s) relevant.push({ type: "sync_operation", id: s.operationId, facts: s });
  }
  if (c.notificationId) {
    const [n] = await db.select({ status: notifications.status, channel: notifications.channel, attempts: notifications.attempts, lastError: notifications.lastError }).from(notifications).where(eq(notifications.id, c.notificationId));
    if (n) relevant.push({ type: "notification", id: c.notificationId, facts: n });
  }
  if (c.paymentId) {
    const [p] = await db.select({ status: payments.status, provider: payments.provider, ledgerStatus: payments.ledgerStatus, failureReason: payments.failureReason }).from(payments).where(eq(payments.id, c.paymentId));
    if (p) relevant.push({ type: "payment", id: c.paymentId, facts: p });
  }
  if (c.transactionId) relevant.push({ type: "transaction", id: c.transactionId, facts: {} });

  const dupWindow = new Date(c.createdAt.getTime() - 7 * DAY);
  const duplicates = await db
    .select({ id: supportCases.id, reference: supportCases.reference, subject: supportCases.subject, status: supportCases.status })
    .from(supportCases)
    .where(
      and(
        ne(supportCases.id, c.id),
        gte(supportCases.createdAt, dupWindow),
        c.shopId ? eq(supportCases.shopId, c.shopId) : sql`false`,
        eq(supportCases.category, c.category),
      ),
    )
    .limit(5);
  const service = ({ payment_issue: "payments", notification_issue: "notifications", sync_issue: "sync", account_access: "api", transaction_issue: "database" } as Record<string, string>)[c.category];
  const relatedIncidents = service ? await db.select({ id: incidents.id, reference: incidents.reference, title: incidents.title, status: incidents.status }).from(incidents).where(and(ne(incidents.status, "resolved"), eq(incidents.service, service as never))) : [];

  const ids = relevant.map((r) => `${r.type}:${r.id}`);
  return {
    summary: `${c.reference} · ${c.category.replace(/_/g, " ")} · ${c.priority} · ${c.status}. "${redact(c.subject)}". ${events.length} timeline entr${events.length === 1 ? "y" : "ies"}${ids.length ? `; linked: ${ids.join(", ")}` : "; no linked record"}.`,
    suggestedCategory: suggestion.category && suggestion.category !== c.category ? suggestion.category : null,
    suggestedPriority: suggestion.priority !== c.priority && rank(suggestion.priority) > rank(c.priority) ? suggestion.priority : null,
    relevant,
    duplicates,
    relatedIncidents,
    nextStep: NEXT_STEP[c.category],
    method: "keyword rules (EN/FR/AR) + structured links; no model",
  };
}
const rank = (p: Priority) => ({ low: 0, normal: 1, high: 2, urgent: 3 })[p];

/** Open cases grouped by category over 7 days, with the related incident service (§54 support section). */
export async function supportClusters(db: Db, actor: Actor, opts: { now?: Date } = {}) {
  requireAdminPermission(actor, "support.view");
  const since = new Date((opts.now ?? new Date()).getTime() - 7 * DAY);
  return db
    .select({ category: supportCases.category, open: sql<number>`count(*) filter (where ${supportCases.status} not in ('resolved','closed'))::int`, total: sql<number>`count(*)::int`, shops: sql<number>`count(distinct ${supportCases.shopId})::int` })
    .from(supportCases)
    .where(gte(supportCases.createdAt, since))
    .groupBy(supportCases.category)
    .orderBy(desc(sql`count(*)`));
}
