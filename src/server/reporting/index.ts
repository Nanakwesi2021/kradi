import "server-only";
import { and, eq, gt, gte, inArray, lt, sql, type SQL } from "drizzle-orm";
import type { Db, Executor } from "../db/client";
import { customerAccounts, ledgerTransactions, merchants, notifications, payments, shops, syncDevices, syncOperations, auditLogs } from "../db/schema";
import { AppError } from "../errors";
import type { Actor } from "../auth/context";
import { requireAdminPermission } from "../admin/core";
import { getSetting } from "../admin/settings";
import { addDays, todayIn, zonedMidnight } from "../admin/util";
import { counter } from "../metrics";

/**
 * The one place admin figures are computed (Phase 7 §37–45). Screens and
 * exports call these functions; nothing re-computes money in a component.
 * Every financial figure reads the ledger (ledger_transactions) or the
 * ledger-maintained balance (customer_accounts.balance_minor, kept equal to
 * the ledger sum by a database trigger). Product analytics are never used.
 * Definitions: docs/reporting.md (same ids as METRICS below).
 */
export const METRICS = {
  transactions_count: "Number of ledger rows (credit, payment, reversal) created in the period. A reversal is its own row.",
  credit_posted: "Sum of amount_minor of credit rows created in the period (gross: a credit reversed later still counts here; its reversal is counted under reversals).",
  payments_recorded: "Sum of amount_minor of payment rows created in the period (cash and online).",
  reversals: "Sum of amount_minor of reversal rows created in the period.",
  net_change: "Sum of effect_minor of rows created in the period = change of outstanding credit over the period.",
  outstanding_credit: "Sum of current customer balances (ledger-maintained) in scope. As of a past date: sum of effect_minor of every row created before the end of that day.",
  active_customers: "Customer accounts with at least one ledger row in the last 30 days.",
  online_payment_success_rate: "succeeded ÷ (succeeded + failed + cancelled + expired) among online payments created in the period; open ones excluded.",
  notification_delivery_rate: "(sent + delivered) ÷ (sent + delivered + failed) among messages created in the period; skipped (opted out, no provider) excluded.",
  sync_conflict_rate: "rejected ÷ received among offline operations first received in the period.",
} as const;

export const REPORTS = ["transaction_volume", "outstanding_credit", "merchant_activity", "customer_growth", "merchant_growth", "payment_success", "notification_delivery", "sync_reliability"] as const;
export type ReportKind = (typeof REPORTS)[number];

export interface ReportFilters {
  from?: string;
  to?: string;
  merchantId?: string;
  shopId?: string;
  type?: string;
  paymentMethod?: string;
  status?: string;
  channel?: string;
  locale?: string;
  asOf?: string;
}

const UUID = /^[0-9a-f-]{36}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const MAX_RANGE_DAYS = 366;

/**
 * Scope and calendar: one shop → that shop's timezone; otherwise the
 * platform reporting timezone. Days are [00:00, next 00:00) there.
 */
export async function reportScope(db: Executor, f: ReportFilters) {
  let timezone = await getSetting(db, "reporting_timezone");
  let shopId: string | undefined;
  let merchantId: string | undefined;
  if (f.shopId && UUID.test(f.shopId)) {
    const [s] = await db.select({ tz: shops.timezone, merchantId: shops.merchantId }).from(shops).where(eq(shops.id, f.shopId));
    if (!s) throw new AppError("NOT_FOUND");
    timezone = s.tz;
    shopId = f.shopId;
    merchantId = s.merchantId;
  } else if (f.merchantId && UUID.test(f.merchantId)) merchantId = f.merchantId;
  const today = todayIn(timezone);
  const to = f.to && DAY.test(f.to) ? f.to : today;
  const from = f.from && DAY.test(f.from) ? f.from : addDays(to, -29);
  if (from > to) throw new AppError("VALIDATION", { fields: { from: "after_to" } });
  if ((Date.parse(to) - Date.parse(from)) / 86_400_000 >= MAX_RANGE_DAYS) throw new AppError("VALIDATION", { fields: { from: "range_too_long" } });
  return { timezone, shopId, merchantId, from, to, start: zonedMidnight(from, timezone), end: zonedMidnight(addDays(to, 1), timezone) };
}
type Scope = Awaited<ReturnType<typeof reportScope>>;

/** Shops in scope as a SQL condition on a shop_id column. */
function inScope(col: Parameters<typeof eq>[0], s: Scope): SQL | undefined {
  if (s.shopId) return eq(col, s.shopId);
  if (s.merchantId) return sql`${col} in (select id from shops where merchant_id = ${s.merchantId})`;
  return undefined;
}
const day = (col: unknown, tz: string) => sql<string>`to_char(${col} at time zone ${tz}, 'YYYY-MM-DD')`;
const n = (v: unknown) => Number(v ?? 0);

// ---------------------------------------------------------------- dashboard (§7)

export async function dashboard(db: Db, actor: Actor) {
  requireAdminPermission(actor, "dashboard.view");
  const tz = await getSetting(db, "reporting_timezone");
  const today = todayIn(tz);
  const start = zonedMidnight(today, tz);
  const [m] = await db
    .select({
      total: sql<number>`count(*)::int`,
      active: sql<number>`count(*) filter (where status = 'active')::int`,
      suspended: sql<number>`count(*) filter (where status = 'suspended')::int`,
      restricted: sql<number>`count(*) filter (where status = 'restricted')::int`,
    })
    .from(merchants);
  const [s] = await db.select({ total: sql<number>`count(*)::int` }).from(shops);
  const [c] = await db
    .select({
      active: sql<number>`count(*) filter (where last_activity_at >= now() - interval '30 days')::int`,
      outstandingMinor: sql<string>`coalesce(sum(balance_minor), 0)`,
    })
    .from(customerAccounts);
  const [t] = await db
    .select({
      count: sql<number>`count(*)::int`,
      creditMinor: sql<string>`coalesce(sum(amount_minor) filter (where type = 'credit'), 0)`,
      paymentsMinor: sql<string>`coalesce(sum(amount_minor) filter (where type = 'payment'), 0)`,
    })
    .from(ledgerTransactions)
    .where(gte(ledgerTransactions.createdAt, start));
  const [p] = await db
    .select({
      failedToday: sql<number>`count(*) filter (where status in ('failed','expired') and updated_at >= ${start})::int`,
      pending: sql<number>`count(*) filter (where status in ('initiated','pending','processing'))::int`,
      needsReview: sql<number>`count(*) filter (where ledger_status = 'needs_review')::int`,
    })
    .from(payments);
  const [nt] = await db.select({ failed: sql<number>`count(*)::int` }).from(notifications).where(and(eq(notifications.status, "failed"), gte(notifications.createdAt, new Date(Date.now() - 24 * 3_600_000))));
  const [sy] = await db.select({ queued: sql<number>`coalesce(sum(queue_size), 0)::int`, devices: sql<number>`count(*) filter (where queue_size > 0)::int` }).from(syncDevices).where(gt(syncDevices.queueSize, 0));
  const [sec] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(auditLogs)
    .where(and(inArray(auditLogs.action, ["auth.login_failed", "authz.denied", "admin.denied", "admin.step_up_failed", "payment.webhook_rejected"]), gte(auditLogs.createdAt, new Date(Date.now() - 24 * 3_600_000))));
  return {
    timezone: tz,
    day: today,
    merchants: m!,
    shops: s!.total,
    activeCustomers: c!.active,
    outstandingMinor: n(c!.outstandingMinor),
    today: { transactions: t!.count, creditMinor: n(t!.creditMinor), paymentsMinor: n(t!.paymentsMinor) },
    payments: p!,
    failedNotifications24h: nt!.failed,
    sync: { pendingReported: sy!.queued, devicesWithPending: sy!.devices },
    // Process-local counters since the server started (no central error store yet).
    systemErrorsSinceStart: counter("api_errors"),
    securityEvents24h: sec!.n,
  };
}

// ---------------------------------------------------------------- reports (§37–40)

export async function runReport(db: Db, actor: Actor, kind: string, f: ReportFilters) {
  requireAdminPermission(actor, "report.view");
  if (!(REPORTS as readonly string[]).includes(kind)) throw new AppError("VALIDATION", { fields: { kind: "kind" } });
  const scope = await reportScope(db, f);
  const rows = await reportRows(db, kind as ReportKind, scope, f);
  return { kind, timezone: scope.timezone, from: scope.from, to: scope.to, scope: { shopId: scope.shopId ?? null, merchantId: scope.merchantId ?? null }, ...rows };
}

export async function reportRows(db: Executor, kind: ReportKind, s: Scope, f: ReportFilters): Promise<{ columns: string[]; rows: Record<string, string | number | null>[]; totals: Record<string, number | null> }> {
  switch (kind) {
    case "transaction_volume": {
      const conds: SQL[] = [gte(ledgerTransactions.createdAt, s.start), lt(ledgerTransactions.createdAt, s.end)];
      const sc = inScope(ledgerTransactions.shopId, s);
      if (sc) conds.push(sc);
      if (f.type && ["credit", "payment", "reversal"].includes(f.type)) conds.push(eq(ledgerTransactions.type, f.type as "credit"));
      if (f.paymentMethod && ["cash", "card", "mobile_wallet", "bank_transfer", "other"].includes(f.paymentMethod)) conds.push(eq(ledgerTransactions.paymentMethod, f.paymentMethod as "cash"));
      const d = day(ledgerTransactions.createdAt, s.timezone);
      const rows = await db
        .select({
          day: d,
          transactions: sql<number>`count(*)::int`,
          credit_minor: sql<string>`coalesce(sum(amount_minor) filter (where type = 'credit'), 0)`,
          payments_minor: sql<string>`coalesce(sum(amount_minor) filter (where type = 'payment'), 0)`,
          reversals_minor: sql<string>`coalesce(sum(amount_minor) filter (where type = 'reversal'), 0)`,
          net_change_minor: sql<string>`coalesce(sum(effect_minor), 0)`,
        })
        .from(ledgerTransactions)
        .where(and(...conds))
        .groupBy(sql`1`)
        .orderBy(sql`1`);
      const out = rows.map((r) => ({ day: r.day, transactions: r.transactions, credit_minor: n(r.credit_minor), payments_minor: n(r.payments_minor), reversals_minor: n(r.reversals_minor), net_change_minor: n(r.net_change_minor) }));
      return { columns: ["day", "transactions", "credit_minor", "payments_minor", "reversals_minor", "net_change_minor"], rows: out, totals: sum(out, ["transactions", "credit_minor", "payments_minor", "reversals_minor", "net_change_minor"]) };
    }
    case "outstanding_credit": {
      // Current: ledger-maintained balances. As of a day: ledger sum up to the end of that day.
      const asOf = f.asOf && DAY.test(f.asOf) ? zonedMidnight(addDays(f.asOf, 1), s.timezone) : null;
      const sc = inScope(shops.id, s);
      const rows = asOf
        ? await db
            .select({ merchant: merchants.businessName, shop: shops.name, shop_id: shops.id, outstanding_minor: sql<string>`coalesce(sum(${ledgerTransactions.effectMinor}), 0)`, customers_owing: sql<number>`null::int` })
            .from(ledgerTransactions)
            .innerJoin(shops, eq(shops.id, ledgerTransactions.shopId))
            .innerJoin(merchants, eq(merchants.id, shops.merchantId))
            .where(and(lt(ledgerTransactions.createdAt, asOf), ...(sc ? [sc] : [])))
            .groupBy(merchants.businessName, shops.name, shops.id)
            .orderBy(sql`4 desc`)
            .limit(500)
        : await db
            .select({ merchant: merchants.businessName, shop: shops.name, shop_id: shops.id, outstanding_minor: sql<string>`coalesce(sum(${customerAccounts.balanceMinor}), 0)`, customers_owing: sql<number>`count(*) filter (where ${customerAccounts.balanceMinor} > 0)::int` })
            .from(customerAccounts)
            .innerJoin(shops, eq(shops.id, customerAccounts.shopId))
            .innerJoin(merchants, eq(merchants.id, shops.merchantId))
            .where(sc)
            .groupBy(merchants.businessName, shops.name, shops.id)
            .orderBy(sql`4 desc`)
            .limit(500);
      const out = rows.map((r) => ({ merchant: r.merchant, shop: r.shop, shop_id: r.shop_id, outstanding_minor: n(r.outstanding_minor), customers_owing: r.customers_owing }));
      // Totals over the whole scope (not just the 500 rows shown).
      const [tot] = asOf
        ? await db.select({ v: sql<string>`coalesce(sum(effect_minor), 0)` }).from(ledgerTransactions).where(and(lt(ledgerTransactions.createdAt, asOf), ...(inScope(ledgerTransactions.shopId, s) ? [inScope(ledgerTransactions.shopId, s)!] : [])))
        : await db.select({ v: sql<string>`coalesce(sum(balance_minor), 0)` }).from(customerAccounts).where(inScope(customerAccounts.shopId, s));
      return { columns: ["merchant", "shop", "outstanding_minor", "customers_owing"], rows: out, totals: { outstanding_minor: n(tot!.v) } };
    }
    case "merchant_activity": {
      const sc = inScope(ledgerTransactions.shopId, s);
      const rows = await db
        .select({
          merchant: merchants.businessName,
          merchant_id: merchants.id,
          status: merchants.status,
          transactions: sql<number>`count(${ledgerTransactions.id})::int`,
          active_customers: sql<number>`count(distinct ${ledgerTransactions.accountId})::int`,
          credit_minor: sql<string>`coalesce(sum(${ledgerTransactions.amountMinor}) filter (where ${ledgerTransactions.type} = 'credit'), 0)`,
          payments_minor: sql<string>`coalesce(sum(${ledgerTransactions.amountMinor}) filter (where ${ledgerTransactions.type} = 'payment'), 0)`,
          last_activity: sql<string | null>`max(${ledgerTransactions.createdAt})::text`,
        })
        .from(ledgerTransactions)
        .innerJoin(shops, eq(shops.id, ledgerTransactions.shopId))
        .innerJoin(merchants, eq(merchants.id, shops.merchantId))
        .where(and(gte(ledgerTransactions.createdAt, s.start), lt(ledgerTransactions.createdAt, s.end), ...(sc ? [sc] : [])))
        .groupBy(merchants.businessName, merchants.id, merchants.status)
        .orderBy(sql`4 desc`)
        .limit(500);
      const out = rows.map((r) => ({ ...r, credit_minor: n(r.credit_minor), payments_minor: n(r.payments_minor) }));
      return { columns: ["merchant", "status", "transactions", "active_customers", "credit_minor", "payments_minor", "last_activity"], rows: out, totals: sum(out, ["transactions", "credit_minor", "payments_minor"]) };
    }
    case "customer_growth": {
      const sc = inScope(customerAccounts.shopId, s);
      const d = day(customerAccounts.createdAt, s.timezone);
      const rows = await db
        .select({ day: d, new_customers: sql<number>`count(*)::int` })
        .from(customerAccounts)
        .where(and(gte(customerAccounts.createdAt, s.start), lt(customerAccounts.createdAt, s.end), ...(sc ? [sc] : [])))
        .groupBy(sql`1`)
        .orderBy(sql`1`);
      return { columns: ["day", "new_customers"], rows, totals: sum(rows, ["new_customers"]) };
    }
    case "merchant_growth": {
      const d = day(merchants.createdAt, s.timezone);
      const rows = await db
        .select({ day: d, new_merchants: sql<number>`count(*)::int`, active_now: sql<number>`count(*) filter (where ${merchants.status} = 'active')::int` })
        .from(merchants)
        .where(and(gte(merchants.createdAt, s.start), lt(merchants.createdAt, s.end), ...(s.merchantId ? [eq(merchants.id, s.merchantId)] : [])))
        .groupBy(sql`1`)
        .orderBy(sql`1`);
      return { columns: ["day", "new_merchants", "active_now"], rows, totals: sum(rows, ["new_merchants", "active_now"]) };
    }
    case "payment_success": {
      const sc = inScope(payments.shopId, s);
      const d = day(payments.createdAt, s.timezone);
      const rows = await db
        .select({
          day: d,
          succeeded: sql<number>`count(*) filter (where status in ('succeeded','refunded'))::int`,
          failed: sql<number>`count(*) filter (where status in ('failed','cancelled','expired'))::int`,
          open: sql<number>`count(*) filter (where status in ('initiated','pending','processing'))::int`,
          succeeded_minor: sql<string>`coalesce(sum(amount_minor) filter (where status in ('succeeded','refunded')), 0)`,
        })
        .from(payments)
        .where(and(gte(payments.createdAt, s.start), lt(payments.createdAt, s.end), ...(sc ? [sc] : [])))
        .groupBy(sql`1`)
        .orderBy(sql`1`);
      const out = rows.map((r) => ({ ...r, succeeded_minor: n(r.succeeded_minor), success_rate: rate(r.succeeded, r.succeeded + r.failed) }));
      const t = sum(out, ["succeeded", "failed", "open", "succeeded_minor"]);
      return { columns: ["day", "succeeded", "failed", "open", "succeeded_minor", "success_rate"], rows: out, totals: { ...t, success_rate: rate(t.succeeded!, t.succeeded! + t.failed!) } };
    }
    case "notification_delivery": {
      const conds: SQL[] = [gte(notifications.createdAt, s.start), lt(notifications.createdAt, s.end)];
      const sc = inScope(notifications.shopId, s);
      if (sc) conds.push(sc);
      if (f.channel && ["sms", "whatsapp", "email", "push"].includes(f.channel)) conds.push(eq(notifications.channel, f.channel as "sms"));
      if (f.locale && ["en", "fr", "ar"].includes(f.locale)) conds.push(eq(notifications.locale, f.locale as "en"));
      const d = day(notifications.createdAt, s.timezone);
      const rows = await db
        .select({
          day: d,
          sent: sql<number>`count(*) filter (where status in ('sent','delivered'))::int`,
          delivered: sql<number>`count(*) filter (where status = 'delivered')::int`,
          failed: sql<number>`count(*) filter (where status = 'failed')::int`,
          skipped: sql<number>`count(*) filter (where status = 'skipped')::int`,
          waiting: sql<number>`count(*) filter (where status in ('queued','processing','retrying'))::int`,
        })
        .from(notifications)
        .where(and(...conds))
        .groupBy(sql`1`)
        .orderBy(sql`1`);
      const out = rows.map((r) => ({ ...r, delivery_rate: rate(r.sent, r.sent + r.failed) }));
      const t = sum(out, ["sent", "delivered", "failed", "skipped", "waiting"]);
      return { columns: ["day", "sent", "delivered", "failed", "skipped", "waiting", "delivery_rate"], rows: out, totals: { ...t, delivery_rate: rate(t.sent!, t.sent! + t.failed!) } };
    }
    case "sync_reliability": {
      const sc = inScope(syncOperations.shopId, s);
      const d = day(syncOperations.firstReceivedAt, s.timezone);
      const rows = await db
        .select({
          day: d,
          received: sql<number>`count(*)::int`,
          applied: sql<number>`count(*) filter (where status = 'applied')::int`,
          rejected: sql<number>`count(*) filter (where status = 'rejected')::int`,
          retried: sql<number>`count(*) filter (where receive_count > 1)::int`,
        })
        .from(syncOperations)
        .where(and(gte(syncOperations.firstReceivedAt, s.start), lt(syncOperations.firstReceivedAt, s.end), ...(sc ? [sc] : [])))
        .groupBy(sql`1`)
        .orderBy(sql`1`);
      const out = rows.map((r) => ({ ...r, conflict_rate: rate(r.rejected, r.received) }));
      const t = sum(out, ["received", "applied", "rejected", "retried"]);
      return { columns: ["day", "received", "applied", "rejected", "retried", "conflict_rate"], rows: out, totals: { ...t, conflict_rate: rate(t.rejected!, t.received!) } };
    }
  }
}

const rate = (a: number, b: number) => (b === 0 ? null : Math.round((a / b) * 1000) / 10);
function sum<T extends Record<string, unknown>>(rows: T[], keys: string[]): Record<string, number> {
  return Object.fromEntries(keys.map((k) => [k, rows.reduce((s, r) => s + n(r[k]), 0)]));
}
