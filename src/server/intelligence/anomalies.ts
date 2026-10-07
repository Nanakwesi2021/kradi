import "server-only";
import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import {
  auditLogs,
  intelligenceAnomalies,
  ledgerTransactions,
  notifications,
  otpChallenges,
  paymentReconciliationFindings,
  paymentWebhooks,
  payments,
  syncOperations,
  users,
} from "../db/schema";
import { AppError } from "../errors";
import type { Actor } from "../auth/context";
import { adminAudit, authorizeAdmin, requireAdminPermission } from "../admin/core";
import { isEnabled } from "../admin/flags";
import { decodeCursor, encodeCursor } from "../admin/util";
import { log } from "../log";
import { sha256 } from "../secret";

/**
 * Anomaly detection (Phase 12 §12–§15, §21, §25–§26, §55–§56).
 *
 * Rules, not a model: each detector is a SQL query with a written threshold,
 * a version, and a sentence explaining what happened, why it was flagged,
 * which numbers support it and what a person should do next. A detector
 * produces a review record and nothing else. No detector — and no review
 * outcome — reverses, freezes, deletes, suspends or changes a balance; the
 * only path to any of that is the existing admin workflow, run by a person.
 *
 * Feedback (dismiss / false positive) is recorded on the record. It is used
 * by people to tune thresholds in a reviewed code change, never to retrain or
 * alter production behaviour silently.
 */
export const DETECTOR_VERSION = "anomaly-rules/1";

export type Severity = "informational" | "low" | "medium" | "high" | "critical";
export type AnomalyCategory = "transaction" | "security" | "operations" | "payments" | "reconciliation";
export type ReviewOutcome = "confirmed" | "dismissed" | "false_positive" | "escalated" | "resolved";

/** Thresholds, in one place so a reviewer can read and change them. */
export const THRESHOLDS = {
  /** Large transaction: amount ≥ this multiple of the shop's 90-day median, with enough history. */
  largeTxMultiple: 10,
  largeTxMinHistory: 20,
  largeTxMinAmountMinor: 50_000,
  /** Burst: credits on one account within one hour. */
  burstCreditsPerHour: 8,
  /** Reversals: share of a shop's last-24h transactions, with volume. */
  reversalShare: 0.25,
  reversalMinVolume: 12,
  /** Same idempotency key replayed with a different payload. */
  idempotencyMismatches: 1,
  /** OTP: failed verifications for one phone in one hour. */
  otpFailuresPerPhone: 5,
  /** Sign-ups in one hour, platform-wide, vs the 7-day hourly mean. */
  signupBurstMin: 30,
  signupBurstMultiple: 5,
  /** Admin denials by one admin in one hour. */
  adminDenialsPerActor: 5,
  /** Phase 13: cross-organization / cross-shop access attempts by one person in one hour. */
  crossScopeAttempts: 5,
  /** Rejected (bad signature, unknown) webhooks in one hour. */
  webhookRejections: 5,
  /** Payment failure rate in the last 24h vs the previous 7 days, per provider. */
  paymentFailureMinVolume: 10,
  paymentFailureIncrease: 1.5,
  paymentFailureMinRate: 0.2,
  /** Notifications failed in the last hour (provider trouble). */
  notificationFailures: 10,
  /** Refused sync operations for one shop in 24h. */
  syncRefusalsPerShop: 10,
  // ---- Phase 17 financial risk signals (docs/FINANCIAL_RISK_ENGINE.md). Evidence only, never actions.
  /** Refunds requested by one shop in 24h. */
  refundsPerShopDay: 3,
  /** Payment attempts on one customer account in 1h (rapid retries). */
  paymentAttemptsPerAccountHour: 4,
  /** Manual settlement adjustments requested in 24h, platform-wide. */
  adjustmentsPerDay: 3,
  /** Ledger replays (same operation id resubmitted) for one shop in 1h: a retry storm. */
  replaysPerShopHour: 20,
  /** Offline operations synced more than this many days after they were recorded. */
  offlineBackdatedDays: 7,
  // ---- Phase 19 network abuse signals (docs/NETWORK_SECURITY_AUDIT.md). Evidence only.
  /** Connect invitations created by one shop in 1h (spam / harvesting). */
  networkInvitationsPerShopHour: 30,
  /** Rejected connect attempts (bad, expired, used tokens) by one person in 1h: probing. */
  networkRejectedPerUserHour: 10,
  /** Referrals sharing one device fingerprint or IP subnet in 7 days: farming. */
  referralsPerFingerprintWeek: 3,
  /** Partner calls refused for scope in 1h. */
  partnerScopeDenialsHour: 10,
} as const;

interface Finding {
  category: AnomalyCategory;
  rule: string;
  severity: Severity;
  shopId?: string | null;
  subjectType?: string;
  subjectId?: string;
  /** Unique per rule + subject + window: re-running the detector does not duplicate. */
  dedupeKey: string;
  what: string;
  why: string;
  evidence: Record<string, unknown>;
  nextStep: string;
}

const HOUR = 3_600_000;
const iso = (d: Date) => d.toISOString();
const hourBucket = (now: Date) => iso(now).slice(0, 13);
const dayBucket = (now: Date) => iso(now).slice(0, 10);
const pct = (x: number) => Math.round(x * 1000) / 10;
const mad = (minor: number) => (minor / 100).toFixed(2);

type Detector = (db: Db, now: Date) => Promise<Finding[]>;

// ---------------------------------------------------------------- transaction

const largeTransactions: Detector = async (db, now) => {
  const since = new Date(now.getTime() - HOUR);
  const rows = (
    (await db.execute(sql`
      with recent as (
        select id, shop_id, account_id, amount_minor, type, reference, created_at
        from ${ledgerTransactions}
        where created_at >= ${iso(since)}::timestamptz and created_at <= ${iso(now)}::timestamptz and type in ('credit','payment')
      ), base as (
        select shop_id, percentile_cont(0.5) within group (order by amount_minor) as median, count(*)::int as n
        from ${ledgerTransactions}
        where created_at >= ${iso(new Date(now.getTime() - 90 * 24 * HOUR))}::timestamptz and created_at < ${iso(since)}::timestamptz
          and type in ('credit','payment') and shop_id in (select shop_id from recent)
        group by shop_id
      )
      select r.id, r.shop_id, r.account_id, r.amount_minor, r.type, r.reference, b.median, b.n
      from recent r join base b on b.shop_id = r.shop_id
      where b.n >= ${THRESHOLDS.largeTxMinHistory}
        and r.amount_minor >= ${THRESHOLDS.largeTxMinAmountMinor}
        and r.amount_minor >= b.median * ${THRESHOLDS.largeTxMultiple}
      limit 200`)) as unknown as { rows: unknown[] }
  ).rows as { id: string; shop_id: string; account_id: string; amount_minor: number; type: string; reference: string; median: number; n: number }[];
  return rows.map((r) => ({
    category: "transaction",
    rule: "large_transaction",
    severity: Number(r.amount_minor) >= Number(r.median) * THRESHOLDS.largeTxMultiple * 5 ? "medium" : "low",
    shopId: r.shop_id,
    subjectType: "transaction",
    subjectId: r.id,
    dedupeKey: `large_transaction:${r.id}`,
    what: `A ${r.type} of ${mad(Number(r.amount_minor))} MAD (${r.reference}) was recorded.`,
    why: `It is ${Math.round(Number(r.amount_minor) / Number(r.median))}× the shop's median transaction over the previous 90 days (${mad(Number(r.median))} MAD, ${r.n} transactions). Threshold: ${THRESHOLDS.largeTxMultiple}×.`,
    evidence: { transactionId: r.id, reference: r.reference, amountMinor: Number(r.amount_minor), medianMinor: Number(r.median), historyCount: r.n },
    nextStep: "Check with the merchant that the amount was typed correctly. If it was a mistake, the merchant reverses it from the transaction; nothing is changed automatically.",
  }));
};

const creditBursts: Detector = async (db, now) => {
  const since = new Date(now.getTime() - HOUR);
  const rows = await db
    .select({ shopId: ledgerTransactions.shopId, accountId: ledgerTransactions.accountId, n: sql<number>`count(*)::int`, total: sql<string>`sum(${ledgerTransactions.amountMinor})` })
    .from(ledgerTransactions)
    .where(and(eq(ledgerTransactions.type, "credit"), gte(ledgerTransactions.createdAt, since), sql`${ledgerTransactions.createdAt} <= ${iso(now)}::timestamptz`))
    .groupBy(ledgerTransactions.shopId, ledgerTransactions.accountId)
    .having(sql`count(*) >= ${THRESHOLDS.burstCreditsPerHour}`);
  return rows.map((r) => ({
    category: "transaction",
    rule: "credit_burst",
    severity: "low",
    shopId: r.shopId,
    subjectType: "customer_account",
    subjectId: r.accountId,
    dedupeKey: `credit_burst:${r.accountId}:${hourBucket(now)}`,
    what: `${r.n} credits were recorded on one customer account within an hour (${mad(Number(r.total))} MAD in total).`,
    why: `More than ${THRESHOLDS.burstCreditsPerHour - 1} credits on one account in one hour is unusual and can mean repeated taps or a stuck device.`,
    evidence: { accountId: r.accountId, credits: r.n, totalMinor: Number(r.total), windowStart: iso(since) },
    nextStep: "Open the account's history and check for duplicates with the merchant. Duplicates are corrected by the merchant with a reversal.",
  }));
};

const reversalRate: Detector = async (db, now) => {
  const since = new Date(now.getTime() - 24 * HOUR);
  const rows = await db
    .select({
      shopId: ledgerTransactions.shopId,
      total: sql<number>`count(*)::int`,
      reversals: sql<number>`count(*) filter (where ${ledgerTransactions.type} = 'reversal')::int`,
    })
    .from(ledgerTransactions)
    .where(and(gte(ledgerTransactions.createdAt, since), sql`${ledgerTransactions.createdAt} <= ${iso(now)}::timestamptz`))
    .groupBy(ledgerTransactions.shopId)
    .having(sql`count(*) >= ${THRESHOLDS.reversalMinVolume} and count(*) filter (where ${ledgerTransactions.type} = 'reversal') >= count(*) * ${THRESHOLDS.reversalShare}::numeric`);
  return rows.map((r) => ({
    category: "transaction",
    rule: "reversal_rate",
    severity: "medium",
    shopId: r.shopId,
    subjectType: "shop",
    subjectId: r.shopId,
    dedupeKey: `reversal_rate:${r.shopId}:${dayBucket(now)}`,
    what: `${r.reversals} of the shop's ${r.total} transactions in the last 24 hours were reversals.`,
    why: `A reversal share of ${pct(r.reversals / r.total)}% is above the ${pct(THRESHOLDS.reversalShare)}% threshold.`,
    evidence: { reversals: r.reversals, transactions: r.total, windowStart: iso(since) },
    nextStep: "Look at who reversed what (audit log). Often staff need help with the app; contact the merchant before drawing conclusions.",
  }));
};

const idempotencyMismatch: Detector = async (db, now) => {
  const since = new Date(now.getTime() - 24 * HOUR);
  const rows = await db
    .select({ shopId: syncOperations.shopId, deviceId: syncOperations.deviceId, n: sql<number>`sum(${syncOperations.mismatchCount})::int`, ops: sql<string[]>`array_agg(${syncOperations.operationId})` })
    .from(syncOperations)
    .where(and(gte(syncOperations.lastReceivedAt, since), sql`${syncOperations.mismatchCount} > 0`))
    .groupBy(syncOperations.shopId, syncOperations.deviceId);
  return rows
    .filter((r) => r.n >= THRESHOLDS.idempotencyMismatches)
    .map((r) => ({
      category: "transaction",
      rule: "duplicate_attempt_mismatch",
      severity: "high",
      shopId: r.shopId,
      subjectType: "device",
      subjectId: r.deviceId ?? "unknown",
      dedupeKey: `duplicate_attempt_mismatch:${r.shopId}:${r.deviceId ?? "unknown"}:${dayBucket(now)}`,
      what: `An operation id was re-sent ${r.n} time(s) with different content.`,
      why: "The same idempotency key with another payload was refused (nothing was posted twice). It points to a client bug or tampering.",
      evidence: { deviceId: r.deviceId, mismatches: r.n, operationIds: (r.ops ?? []).slice(0, 10) },
      nextStep: "Check the device's app version in Sync operations and the operations listed. The ledger already refused the duplicates.",
    }));
};

// ---------------------------------------------------------------- security

const otpFailures: Detector = async (db, now) => {
  const since = new Date(now.getTime() - HOUR);
  const rows = await db
    .select({ phone: otpChallenges.phone, failed: sql<number>`sum(${otpChallenges.attempts})::int` })
    .from(otpChallenges)
    .where(and(gte(otpChallenges.createdAt, since), sql`${otpChallenges.consumedAt} is null`))
    .groupBy(otpChallenges.phone)
    .having(sql`sum(${otpChallenges.attempts}) >= ${THRESHOLDS.otpFailuresPerPhone}`);
  return rows.map((r) => {
    const masked = `${r.phone.slice(0, 6)}••••${r.phone.slice(-2)}`;
    return {
      category: "security",
      rule: "otp_failures",
      severity: r.failed >= THRESHOLDS.otpFailuresPerPhone * 3 ? "high" : "medium",
      subjectType: "phone",
      subjectId: masked,
      dedupeKey: `otp_failures:${sha256(r.phone).slice(0, 24)}:${hourBucket(now)}`,
      what: `${r.failed} wrong codes were entered for ${masked} in the last hour.`,
      why: `Threshold: ${THRESHOLDS.otpFailuresPerPhone} failed verifications for one number per hour. The existing OTP lockout and rate limits already apply.`,
      evidence: { phoneMasked: masked, failedAttempts: r.failed, windowStart: iso(since) },
      nextStep: "No action is taken on the account. Watch for the same pattern across many numbers (credential stuffing) and check the rate-limit settings.",
    };
  });
};

const signupBurst: Detector = async (db, now) => {
  const since = new Date(now.getTime() - HOUR);
  const [r] = await db
    .select({
      lastHour: sql<number>`count(*) filter (where ${users.createdAt} >= ${iso(since)}::timestamptz)::int`,
      week: sql<number>`count(*) filter (where ${users.createdAt} < ${iso(since)}::timestamptz)::int`,
    })
    .from(users)
    .where(and(gte(users.createdAt, new Date(now.getTime() - 7 * 24 * HOUR)), sql`${users.createdAt} <= ${iso(now)}::timestamptz`));
  const mean = (r?.week ?? 0) / (7 * 24 - 1);
  if (!r || r.lastHour < THRESHOLDS.signupBurstMin || r.lastHour < mean * THRESHOLDS.signupBurstMultiple) return [];
  return [
    {
      category: "security",
      rule: "signup_burst",
      severity: "medium",
      subjectType: "platform",
      subjectId: "users",
      dedupeKey: `signup_burst:${hourBucket(now)}`,
      what: `${r.lastHour} new accounts were created in the last hour.`,
      why: `The 7-day hourly average is ${mean.toFixed(1)}. Threshold: at least ${THRESHOLDS.signupBurstMin} and ${THRESHOLDS.signupBurstMultiple}× the average.`,
      evidence: { lastHour: r.lastHour, hourlyMean7d: Math.round(mean * 10) / 10 },
      nextStep: "Check whether a campaign or pilot onboarding explains it (Growth). If not, review OTP request logs for automated sign-ups.",
    },
  ];
};

const adminDenials: Detector = async (db, now) => {
  const since = new Date(now.getTime() - HOUR);
  const rows = await db
    .select({ actor: auditLogs.actorUserId, n: sql<number>`count(*)::int`, perms: sql<string[]>`array_agg(distinct ${auditLogs.metadata}->>'permission')` })
    .from(auditLogs)
    .where(and(inArray(auditLogs.action, ["admin.denied", "admin.step_up_failed"]), gte(auditLogs.createdAt, since)))
    .groupBy(auditLogs.actorUserId)
    .having(sql`count(*) >= ${THRESHOLDS.adminDenialsPerActor}`);
  return rows.map((r) => ({
    category: "security",
    rule: "admin_denials",
    severity: "high",
    subjectType: "admin",
    subjectId: r.actor ?? "unknown",
    dedupeKey: `admin_denials:${r.actor}:${hourBucket(now)}`,
    what: `One administrator was refused ${r.n} times in the last hour.`,
    why: `Threshold: ${THRESHOLDS.adminDenialsPerActor} refusals per admin per hour. Repeated refusals can mean probing for permissions.`,
    evidence: { adminUserId: r.actor, denials: r.n, permissions: (r.perms ?? []).filter(Boolean) },
    nextStep: "Review the admin's recent activity in the audit log. Role changes are made by the platform owner in Admins, with a reason.",
  }));
};

const crossScopeAttempts: Detector = async (db, now) => {
  const since = new Date(now.getTime() - HOUR);
  const rows = await db
    .select({ actor: auditLogs.actorUserId, n: sql<number>`count(*)::int`, kinds: sql<string[]>`array_agg(distinct ${auditLogs.metadata}->>'reason')` })
    .from(auditLogs)
    .where(and(inArray(auditLogs.action, ["org.denied", "sync.shop_mismatch"]), gte(auditLogs.createdAt, since)))
    .groupBy(auditLogs.actorUserId)
    .having(sql`count(*) >= ${THRESHOLDS.crossScopeAttempts}`);
  return rows.map((r) => ({
    category: "security",
    rule: "cross_scope_attempts",
    severity: "high",
    subjectType: "user",
    subjectId: r.actor ?? "unknown",
    dedupeKey: `cross_scope_attempts:${r.actor}:${hourBucket(now)}`,
    what: `One user made ${r.n} requests outside their organization or shop scope in the last hour.`,
    why: `Threshold: ${THRESHOLDS.crossScopeAttempts} per hour. Each was refused (NOT_FOUND / FORBIDDEN); repeated attempts can mean probing for other tenants' ids.`,
    evidence: { userId: r.actor, attempts: r.n, reasons: (r.kinds ?? []).filter(Boolean) },
    nextStep: "Review the user's audit trail. Nothing was exposed; access changes are made by the organization owner or a platform admin.",
  }));
};

const webhookRejections: Detector = async (db, now) => {
  const since = new Date(now.getTime() - HOUR);
  const rows = await db
    .select({ provider: paymentWebhooks.provider, n: sql<number>`count(*)::int`, reasons: sql<string[]>`array_agg(distinct ${paymentWebhooks.rejectReason})` })
    .from(paymentWebhooks)
    .where(and(eq(paymentWebhooks.outcome, "rejected"), gte(paymentWebhooks.receivedAt, since)))
    .groupBy(paymentWebhooks.provider)
    .having(sql`count(*) >= ${THRESHOLDS.webhookRejections}`);
  return rows.map((r) => ({
    category: "security",
    rule: "webhook_rejections",
    severity: "high",
    subjectType: "provider",
    subjectId: r.provider,
    dedupeKey: `webhook_rejections:${r.provider}:${hourBucket(now)}`,
    what: `${r.n} webhooks from "${r.provider}" were rejected in the last hour.`,
    why: `Threshold: ${THRESHOLDS.webhookRejections}. Rejections are signature or payload failures: forged calls, or a rotated secret.`,
    evidence: { provider: r.provider, rejected: r.n, reasons: (r.reasons ?? []).filter(Boolean) },
    nextStep: "Check that the webhook secret matches the provider dashboard. Payment state is never taken from a rejected webhook.",
  }));
};

// ---------------------------------------------------------------- operations / payments / reconciliation

const paymentFailureRate: Detector = async (db, now) => {
  const day = new Date(now.getTime() - 24 * HOUR);
  const week = new Date(now.getTime() - 8 * 24 * HOUR);
  const rows = await db
    .select({
      provider: payments.provider,
      cur: sql<number>`count(*) filter (where ${payments.updatedAt} >= ${iso(day)}::timestamptz and ${payments.status} in ('succeeded','refunded','failed','cancelled','expired'))::int`,
      curFailed: sql<number>`count(*) filter (where ${payments.updatedAt} >= ${iso(day)}::timestamptz and ${payments.status} in ('failed','cancelled','expired'))::int`,
      base: sql<number>`count(*) filter (where ${payments.updatedAt} < ${iso(day)}::timestamptz and ${payments.status} in ('succeeded','refunded','failed','cancelled','expired'))::int`,
      baseFailed: sql<number>`count(*) filter (where ${payments.updatedAt} < ${iso(day)}::timestamptz and ${payments.status} in ('failed','cancelled','expired'))::int`,
    })
    .from(payments)
    .where(and(gte(payments.updatedAt, week), sql`${payments.updatedAt} <= ${iso(now)}::timestamptz`))
    .groupBy(payments.provider);
  const out: Finding[] = [];
  for (const r of rows) {
    if (r.cur < THRESHOLDS.paymentFailureMinVolume) continue;
    const rate = r.curFailed / r.cur;
    const baseRate = r.base ? r.baseFailed / r.base : null;
    if (rate < THRESHOLDS.paymentFailureMinRate) continue;
    if (baseRate !== null && baseRate > 0 && rate < baseRate * THRESHOLDS.paymentFailureIncrease) continue;
    const change = baseRate ? Math.round(((rate - baseRate) / baseRate) * 100) : null;
    out.push({
      category: "payments",
      rule: "payment_failure_rate",
      severity: rate >= 0.5 ? "high" : "medium",
      subjectType: "provider",
      subjectId: r.provider,
      dedupeKey: `payment_failure_rate:${r.provider}:${dayBucket(now)}`,
      what: `Payment failures for provider "${r.provider}": ${r.curFailed} of ${r.cur} (${pct(rate)}%) in the last 24 hours.`,
      why:
        baseRate === null
          ? `No baseline in the previous 7 days; the rate is above the ${pct(THRESHOLDS.paymentFailureMinRate)}% floor.`
          : `${change !== null ? `${change >= 0 ? "+" : ""}${change}%` : "n/a"} against the previous 7-day rate of ${pct(baseRate)}% (${r.baseFailed} of ${r.base}).`,
      evidence: { provider: r.provider, last24h: { completed: r.cur, failed: r.curFailed }, previous7d: { completed: r.base, failed: r.baseFailed } },
      nextStep: "Check the provider status page and Payments → failures by reason. Payment verification stays with the provider check and webhooks; nothing is retried automatically.",
    });
  }
  return out;
};

const reconciliationMismatches: Detector = async (db, now) => {
  const since = new Date(now.getTime() - 24 * HOUR);
  const rows = await db
    .select({ kind: paymentReconciliationFindings.kind, n: sql<number>`count(*)::int`, sample: sql<string[]>`array_agg(${paymentReconciliationFindings.paymentId}::text)` })
    .from(paymentReconciliationFindings)
    .where(and(eq(paymentReconciliationFindings.result, "mismatch"), gte(paymentReconciliationFindings.createdAt, since)))
    .groupBy(paymentReconciliationFindings.kind);
  return rows.map((r) => ({
    category: "reconciliation",
    rule: `reconciliation_${r.kind}`,
    severity: ["provider_amount", "provider_currency", "ledger_missing", "ledger_amount"].includes(r.kind) ? "critical" : "high",
    subjectType: "reconciliation_kind",
    subjectId: r.kind,
    dedupeKey: `reconciliation:${r.kind}:${dayBucket(now)}`,
    what: `${r.n} reconciliation mismatch(es) of kind "${r.kind}" in the last 24 hours.`,
    why: RECON_EXPLAIN[r.kind] ?? "The deterministic reconciliation found KREDI and the provider disagree.",
    evidence: { kind: r.kind, count: r.n, paymentIds: (r.sample ?? []).filter(Boolean).slice(0, 10) },
    nextStep: "Open Payments → Reconciliation. Money differences are fixed only through a two-person correction.",
  }));
};

/** Plain explanations for each reconciliation finding kind (§26). */
export const RECON_EXPLAIN: Record<string, string> = {
  provider_status: "State mismatch: the provider and KREDI disagree on whether the payment succeeded.",
  provider_amount: "Amount mismatch: the provider confirmed a different amount from the one KREDI recorded.",
  provider_currency: "Currency mismatch: the provider reported a currency other than MAD.",
  ledger_missing: "Likely missing ledger posting: the provider shows success but no ledger transaction exists.",
  ledger_amount: "The ledger transaction amount differs from the payment amount.",
  ledger_orphan: "A provider-sourced ledger transaction has no matching payment.",
  provider_unreachable: "Likely missing provider record: the provider could not confirm this payment.",
};

const notificationFailures: Detector = async (db, now) => {
  const since = new Date(now.getTime() - HOUR);
  const rows = await db
    .select({ channel: notifications.channel, n: sql<number>`count(*)::int`, errors: sql<string[]>`array_agg(distinct ${notifications.lastError})` })
    .from(notifications)
    .where(and(eq(notifications.status, "failed"), gte(notifications.createdAt, since)))
    .groupBy(notifications.channel)
    .having(sql`count(*) >= ${THRESHOLDS.notificationFailures}`);
  return rows.map((r) => ({
    category: "operations",
    rule: "notification_failures",
    severity: "medium",
    subjectType: "channel",
    subjectId: r.channel,
    dedupeKey: `notification_failures:${r.channel}:${hourBucket(now)}`,
    what: `${r.n} ${r.channel} messages failed in the last hour.`,
    why: `Threshold: ${THRESHOLDS.notificationFailures} per hour per channel. Errors seen: ${(r.errors ?? []).filter(Boolean).slice(0, 3).join(", ") || "n/a"}.`,
    evidence: { channel: r.channel, failed: r.n, errors: (r.errors ?? []).filter(Boolean).slice(0, 10) },
    nextStep: "Check the messaging provider. Retries follow the bounded retry policy; money operations are unaffected.",
  }));
};

const syncRefusals: Detector = async (db, now) => {
  const since = new Date(now.getTime() - 24 * HOUR);
  const rows = await db
    .select({ shopId: syncOperations.shopId, n: sql<number>`count(*)::int`, codes: sql<string[]>`array_agg(distinct ${syncOperations.errorCode})` })
    .from(syncOperations)
    .where(and(eq(syncOperations.status, "rejected"), gte(syncOperations.lastReceivedAt, since)))
    .groupBy(syncOperations.shopId)
    .having(sql`count(*) >= ${THRESHOLDS.syncRefusalsPerShop}`);
  return rows.map((r) => ({
    category: "operations",
    rule: "sync_refusals",
    severity: "medium",
    shopId: r.shopId,
    subjectType: "shop",
    subjectId: r.shopId,
    dedupeKey: `sync_refusals:${r.shopId}:${dayBucket(now)}`,
    what: `${r.n} offline operations from this shop were refused in the last 24 hours.`,
    why: `Threshold: ${THRESHOLDS.syncRefusalsPerShop}. Codes: ${(r.codes ?? []).filter(Boolean).join(", ")}.`,
    evidence: { refused: r.n, errorCodes: (r.codes ?? []).filter(Boolean) },
    nextStep: "Open Sync operations for the shop. Refused operations stay on the device (never discarded) and can be retried with the same key.",
  }));
};

// ---------------------------------------------------------------- financial risk (Phase 17 §29–§30)

const rowsOf = async <T,>(db: Db, q: ReturnType<typeof sql>) => ((await db.execute(q)) as unknown as { rows: T[] }).rows;

const refundBurst: Detector = async (db, now) => {
  const since = new Date(now.getTime() - 24 * HOUR);
  const rows = await rowsOf<{ shop_id: string; n: number; minor: string }>(
    db,
    sql`select p.shop_id, count(*)::int as n, coalesce(sum(r.amount_minor), 0)::text as minor from payment_refunds r join payments p on p.id = r.payment_id
        where r.created_at >= ${iso(since)}::timestamptz and r.created_at <= ${iso(now)}::timestamptz group by p.shop_id having count(*) >= ${THRESHOLDS.refundsPerShopDay}`,
  );
  return rows.map((r) => ({
    category: "payments",
    rule: "refund_burst",
    severity: "medium",
    shopId: r.shop_id,
    subjectType: "shop",
    subjectId: r.shop_id,
    dedupeKey: `refund_burst:${r.shop_id}:${dayBucket(now)}`,
    what: `${r.n} refunds (${mad(Number(r.minor))} MAD) were requested by this shop in 24 hours.`,
    why: `At least ${THRESHOLDS.refundsPerShopDay} refunds in a day is unusual for one shop.`,
    evidence: { refunds: r.n, amountMinor: Number(r.minor), windowStart: iso(since) },
    nextStep: "Check the refunds with the merchant (Payments). Refunds are provider-confirmed and audited; nothing is blocked automatically.",
  }));
};

const paymentRetryBurst: Detector = async (db, now) => {
  const since = new Date(now.getTime() - HOUR);
  const rows = await rowsOf<{ account_id: string; shop_id: string; n: number }>(
    db,
    sql`select p.account_id, p.shop_id, count(*)::int as n from payment_attempts a join payments p on p.id = a.payment_id
        where a.created_at >= ${iso(since)}::timestamptz and a.created_at <= ${iso(now)}::timestamptz group by p.account_id, p.shop_id having count(*) >= ${THRESHOLDS.paymentAttemptsPerAccountHour}`,
  );
  return rows.map((r) => ({
    category: "payments",
    rule: "payment_retry_burst",
    severity: "low",
    shopId: r.shop_id,
    subjectType: "customer_account",
    subjectId: r.account_id,
    dedupeKey: `payment_retry_burst:${r.account_id}:${hourBucket(now)}`,
    what: `${r.n} online payment attempts on one customer account within an hour.`,
    why: "Rapid retries can mean a failing card, a confused customer, or card testing.",
    evidence: { attempts: r.n, windowStart: iso(since) },
    nextStep: "Look at the attempts' provider statuses. No customer is refused or scored because of this signal.",
  }));
};

const adjustmentVolume: Detector = async (db, now) => {
  const since = new Date(now.getTime() - 24 * HOUR);
  const [r] = await rowsOf<{ n: number; minor: string }>(db, sql`select count(*)::int as n, coalesce(sum(abs(amount_minor)), 0)::text as minor from settlement_adjustments where source = 'manual' and created_at >= ${iso(since)}::timestamptz and created_at <= ${iso(now)}::timestamptz`);
  if (!r || r.n < THRESHOLDS.adjustmentsPerDay) return [];
  return [
    {
      category: "reconciliation",
      rule: "adjustment_volume",
      severity: "high",
      dedupeKey: `adjustment_volume:${dayBucket(now)}`,
      what: `${r.n} manual settlement adjustments (${mad(Number(r.minor))} MAD in absolute value) in 24 hours.`,
      why: `More than ${THRESHOLDS.adjustmentsPerDay - 1} manual adjustments a day is unusual; adjustments explain differences and should be rare.`,
      evidence: { adjustments: r.n, absAmountMinor: Number(r.minor), windowStart: iso(since) },
      nextStep: "Review who requested and approved each adjustment (finance audit). Adjustments never change provider records or the credit ledger.",
    },
  ];
};

const replayStorm: Detector = async (db, now) => {
  const since = new Date(now.getTime() - HOUR);
  const rows = await rowsOf<{ shop_id: string; n: number }>(db, sql`select shop_id, count(*)::int as n from audit_logs where action = 'transaction.replayed' and created_at >= ${iso(since)}::timestamptz and created_at <= ${iso(now)}::timestamptz and shop_id is not null group by shop_id having count(*) >= ${THRESHOLDS.replaysPerShopHour}`);
  return rows.map((r) => ({
    category: "transaction",
    rule: "duplicate_financial_requests",
    severity: "low",
    shopId: r.shop_id,
    subjectType: "shop",
    subjectId: r.shop_id,
    dedupeKey: `duplicate_financial_requests:${r.shop_id}:${hourBucket(now)}`,
    what: `${r.n} money operations from this shop were sent again with an id already posted, within an hour.`,
    why: "Each replay was answered with the original transaction (no double posting); this many usually means a device or network retry loop.",
    evidence: { replays: r.n, windowStart: iso(since) },
    nextStep: "Check the shop's devices (Sync). No money effect: every replay returned the original.",
  }));
};

const offlineBackdated: Detector = async (db, now) => {
  const since = new Date(now.getTime() - 24 * HOUR);
  const rows = await rowsOf<{ shop_id: string; n: number; max_days: number }>(
    db,
    sql`select shop_id, count(*)::int as n, max(extract(epoch from (created_at - client_recorded_at)) / 86400)::int as max_days from ledger_transactions
        where created_at >= ${iso(since)}::timestamptz and created_at <= ${iso(now)}::timestamptz and client_recorded_at is not null
          and created_at - client_recorded_at > make_interval(days => ${THRESHOLDS.offlineBackdatedDays}) group by shop_id`,
  );
  return rows.map((r) => ({
    category: "transaction",
    rule: "offline_backdated",
    severity: "low",
    shopId: r.shop_id,
    subjectType: "shop",
    subjectId: r.shop_id,
    dedupeKey: `offline_backdated:${r.shop_id}:${dayBucket(now)}`,
    what: `${r.n} offline operations reached the server more than ${THRESHOLDS.offlineBackdatedDays} days after they were recorded (up to ${r.max_days} days).`,
    why: "Long offline periods are allowed (authority is re-checked at sync), but very old operations deserve a look.",
    evidence: { operations: r.n, maxDays: r.max_days },
    nextStep: "Confirm with the merchant that the device was offline that long. Each operation was authorized against the current role, shop status and device status when it synced.",
  }));
};

// ---------------------------------------------------------------- network (Phase 19)

const networkInvitationSpam: Detector = async (db, now) => {
  const rows = await db
    .select({ shopId: auditLogs.shopId, n: sql<number>`count(*)::int` })
    .from(auditLogs)
    .where(and(eq(auditLogs.action, "network.invitation_created"), gte(auditLogs.createdAt, new Date(now.getTime() - HOUR))))
    .groupBy(auditLogs.shopId)
    .having(sql`count(*) >= ${THRESHOLDS.networkInvitationsPerShopHour}`);
  return rows.map((r) => ({
    category: "security" as const,
    rule: "network_invitation_spam",
    severity: "medium" as const,
    shopId: r.shopId,
    subjectType: "shop",
    subjectId: r.shopId ?? "unknown",
    dedupeKey: `network_invitation_spam:${r.shopId}:${hourBucket(now)}`,
    what: `One shop created ${r.n} connect invitations in the last hour.`,
    why: `Threshold: ${THRESHOLDS.networkInvitationsPerShopHour} per hour (the hard limit is 60). Many invitations can mean spam or harvesting customer phone numbers.`,
    evidence: { invitations: r.n },
    nextStep: "Look at the shop's recent connections. Suspending its network membership is a separate admin action with a reason.",
  }));
};

const networkConnectProbing: Detector = async (db, now) => {
  const rows = await db
    .select({ actor: auditLogs.actorUserId, n: sql<number>`count(*)::int` })
    .from(auditLogs)
    .where(and(eq(auditLogs.action, "network.invitation_rejected"), gte(auditLogs.createdAt, new Date(now.getTime() - HOUR))))
    .groupBy(auditLogs.actorUserId)
    .having(sql`count(*) >= ${THRESHOLDS.networkRejectedPerUserHour}`);
  return rows.map((r) => ({
    category: "security" as const,
    rule: "network_connect_probing",
    severity: "medium" as const,
    subjectType: "user",
    subjectId: r.actor ?? "unknown",
    dedupeKey: `network_connect_probing:${r.actor}:${hourBucket(now)}`,
    what: `One person tried ${r.n} unusable connect links or QR codes in the last hour.`,
    why: `Threshold: ${THRESHOLDS.networkRejectedPerUserHour} per hour. Repeated invalid tokens can mean guessing or replaying invitations.`,
    evidence: { rejected: r.n },
    nextStep: "Check the person's sessions. Rate limits already slow them; no account action follows automatically.",
  }));
};

const referralFarming: Detector = async (db, now) => {
  const since = new Date(now.getTime() - 7 * 24 * HOUR);
  const rows = (
    (await db.execute(sql`
      select key, kind, count(*)::int as n, count(distinct referrer_merchant_id)::int as referrers
      from (
        select device_fingerprint as key, 'device' as kind, referrer_merchant_id from merchant_referrals where device_fingerprint is not null and created_at >= ${iso(since)}::timestamptz
        union all
        select ip_subnet as key, 'subnet' as kind, referrer_merchant_id from merchant_referrals where ip_subnet is not null and created_at >= ${iso(since)}::timestamptz
      ) x group by key, kind having count(*) >= ${THRESHOLDS.referralsPerFingerprintWeek}`)) as unknown as { rows: { key: string; kind: string; n: number; referrers: number }[] }
  ).rows;
  return rows.map((r) => ({
    category: "security" as const,
    rule: "referral_farming",
    severity: "low" as const,
    subjectType: `referral_${r.kind}`,
    subjectId: sha256(r.key).slice(0, 16),
    dedupeKey: `referral_farming:${r.kind}:${sha256(r.key).slice(0, 16)}:${dayBucket(now)}`,
    what: `${r.n} referrals in 7 days share one ${r.kind === "device" ? "device" : "network subnet"}.`,
    why: `Threshold: ${THRESHOLDS.referralsPerFingerprintWeek}. Shared devices are normal in families and markets, so this is a prompt to look, not proof.`,
    evidence: { referrals: r.n, distinctReferrers: r.referrers, kind: r.kind },
    nextStep: "Review the referrals before any reward. Rewards are not activated (NETWORK_ECONOMICS.md).",
  }));
};

const partnerScopeDenials: Detector = async (db, now) => {
  const rows = await db
    .select({ partner: auditLogs.entityId, n: sql<number>`count(*)::int` })
    .from(auditLogs)
    .where(and(eq(auditLogs.action, "network.partner_denied"), gte(auditLogs.createdAt, new Date(now.getTime() - HOUR))))
    .groupBy(auditLogs.entityId)
    .having(sql`count(*) >= ${THRESHOLDS.partnerScopeDenialsHour}`);
  return rows.map((r) => ({
    category: "security" as const,
    rule: "partner_scope_denials",
    severity: "high" as const,
    subjectType: "partner_app",
    subjectId: r.partner ?? "unknown",
    dedupeKey: `partner_scope_denials:${r.partner}:${hourBucket(now)}`,
    what: `A partner was refused ${r.n} times for asking beyond its scopes in the last hour.`,
    why: `Threshold: ${THRESHOLDS.partnerScopeDenialsHour}. A correct integration never asks for what it was not granted: a bug, or a compromised credential.`,
    evidence: { denials: r.n },
    nextStep: "Contact the partner's security contact. Suspension (revokes all tokens) is in Admin → Network, with a reason.",
  }));
};

export const DETECTORS: Record<string, Detector> = {
  network_invitation_spam: networkInvitationSpam,
  network_connect_probing: networkConnectProbing,
  referral_farming: referralFarming,
  partner_scope_denials: partnerScopeDenials,
  refund_burst: refundBurst,
  payment_retry_burst: paymentRetryBurst,
  adjustment_volume: adjustmentVolume,
  duplicate_financial_requests: replayStorm,
  offline_backdated: offlineBackdated,
  large_transaction: largeTransactions,
  credit_burst: creditBursts,
  reversal_rate: reversalRate,
  duplicate_attempt_mismatch: idempotencyMismatch,
  otp_failures: otpFailures,
  signup_burst: signupBurst,
  admin_denials: adminDenials,
  cross_scope_attempts: crossScopeAttempts,
  webhook_rejections: webhookRejections,
  payment_failure_rate: paymentFailureRate,
  reconciliation: reconciliationMismatches,
  notification_failures: notificationFailures,
  sync_refusals: syncRefusals,
};

/**
 * Runs every detector and stores new findings. Idempotent (dedupe key).
 * A failing detector is logged and skipped; the others still run.
 */
export async function runAnomalyDetection(db: Db, opts: { now?: Date } = {}) {
  const now = opts.now ?? new Date();
  if (!(await isEnabled(db, "anomaly_detection"))) return { enabled: false, created: 0, detectors: {} as Record<string, number | "error"> };
  const detectors: Record<string, number | "error"> = {};
  let created = 0;
  for (const [name, run] of Object.entries(DETECTORS)) {
    try {
      const found = await run(db, now);
      detectors[name] = found.length;
      for (const f of found) {
        const [row] = await db
          .insert(intelligenceAnomalies)
          .values({
            category: f.category,
            rule: f.rule,
            severity: f.severity,
            shopId: f.shopId ?? null,
            subjectType: f.subjectType ?? null,
            subjectId: f.subjectId ?? null,
            dedupeKey: f.dedupeKey,
            what: f.what,
            why: f.why,
            evidence: f.evidence,
            nextStep: f.nextStep,
            detectorVersion: DETECTOR_VERSION,
            createdAt: now,
          })
          .onConflictDoNothing({ target: intelligenceAnomalies.dedupeKey })
          .returning({ id: intelligenceAnomalies.id });
        if (row) created++;
      }
    } catch (e) {
      detectors[name] = "error";
      log.error("anomaly.detector_failed", { detector: name, error: e });
    }
  }
  return { enabled: true, created, detectors };
}

// ---------------------------------------------------------------- review (§13, §44, §56)

export const REVIEW_TRANSITIONS: Record<string, ReviewOutcome[]> = {
  open: ["confirmed", "dismissed", "false_positive", "escalated"],
  escalated: ["confirmed", "dismissed", "false_positive", "resolved"],
  confirmed: ["resolved", "escalated"],
  dismissed: [],
  false_positive: [],
  resolved: [],
};

export async function listAnomalies(
  db: Db,
  actor: Actor,
  q: { status?: string; category?: string; severity?: string; shopId?: string; cursor?: string | null } = {},
) {
  requireAdminPermission(actor, "intelligence.view");
  const cur = decodeCursor(q.cursor ?? null);
  const rows = await db
    .select()
    .from(intelligenceAnomalies)
    .where(
      and(
        q.status ? eq(intelligenceAnomalies.status, q.status as never) : undefined,
        q.category ? eq(intelligenceAnomalies.category, q.category) : undefined,
        q.severity ? eq(intelligenceAnomalies.severity, q.severity as never) : undefined,
        q.shopId ? eq(intelligenceAnomalies.shopId, q.shopId) : undefined,
        cur ? sql`(${intelligenceAnomalies.createdAt}, ${intelligenceAnomalies.id}) < (${cur.at}::timestamptz, ${cur.id}::uuid)` : undefined,
      ),
    )
    .orderBy(desc(intelligenceAnomalies.createdAt), desc(intelligenceAnomalies.id))
    .limit(51);
  const items = rows.slice(0, 50);
  const last = rows.length > 50 ? items[items.length - 1]! : null;
  return { items, next: last ? encodeCursor(last.createdAt, last.id) : null };
}

export async function anomalyCounts(db: Db, actor: Actor) {
  requireAdminPermission(actor, "intelligence.view");
  return db
    .select({ category: intelligenceAnomalies.category, severity: intelligenceAnomalies.severity, n: sql<number>`count(*)::int` })
    .from(intelligenceAnomalies)
    .where(inArray(intelligenceAnomalies.status, ["open", "escalated"]))
    .groupBy(intelligenceAnomalies.category, intelligenceAnomalies.severity);
}

/**
 * A person records the outcome. Recording it changes this record only:
 * corrections, suspensions or account changes are separate admin actions
 * with their own permission, reason and audit.
 */
export async function reviewAnomaly(db: Db, actor: Actor, id: string, input: { outcome: ReviewOutcome; note: string }) {
  const admin = await authorizeAdmin(db, actor, "intelligence.review", { entityType: "anomaly", entityId: id });
  const note = input.note.trim();
  if (note.length < 5 || note.length > 1000) throw new AppError("VALIDATION", { fields: { note: "reason" } });
  return db.transaction(async (tx) => {
    const [a] = await tx.select().from(intelligenceAnomalies).where(eq(intelligenceAnomalies.id, id)).for("update");
    if (!a) throw new AppError("NOT_FOUND");
    if (!(REVIEW_TRANSITIONS[a.status] ?? []).includes(input.outcome)) throw new AppError("CONFLICT", { reason: "invalid_transition", from: a.status, to: input.outcome });
    const [updated] = await tx
      .update(intelligenceAnomalies)
      .set({ status: input.outcome, reviewedBy: admin.userId, reviewedAt: new Date(), reviewNote: note })
      .where(eq(intelligenceAnomalies.id, id))
      .returning();
    await adminAudit(tx, admin, {
      action: "intelligence.anomaly_reviewed",
      permission: "intelligence.review",
      entityType: "anomaly",
      entityId: id,
      shopId: a.shopId,
      reason: note,
      metadata: { rule: a.rule, severity: a.severity, from: a.status, to: input.outcome, detectorVersion: a.detectorVersion },
    });
    return updated!;
  });
}

/** Review outcomes per rule: the evidence for tuning thresholds (§56–§57). */
export async function ruleFeedback(db: Db, actor: Actor, since = new Date(Date.now() - 90 * 24 * HOUR)) {
  requireAdminPermission(actor, "intelligence.view");
  const rows = await db
    .select({
      rule: intelligenceAnomalies.rule,
      total: sql<number>`count(*)::int`,
      confirmed: sql<number>`count(*) filter (where ${intelligenceAnomalies.status} in ('confirmed','resolved'))::int`,
      falsePositive: sql<number>`count(*) filter (where ${intelligenceAnomalies.status} = 'false_positive')::int`,
      dismissed: sql<number>`count(*) filter (where ${intelligenceAnomalies.status} = 'dismissed')::int`,
      open: sql<number>`count(*) filter (where ${intelligenceAnomalies.status} in ('open','escalated'))::int`,
    })
    .from(intelligenceAnomalies)
    .where(gte(intelligenceAnomalies.createdAt, since))
    .groupBy(intelligenceAnomalies.rule);
  return rows.map((r) => {
    const reviewed = r.confirmed + r.falsePositive;
    // Precision only where people actually reviewed enough cases; never invented.
    return { ...r, precision: reviewed >= 10 ? Math.round((r.confirmed / reviewed) * 1000) / 10 : null, reviewed };
  });
}
