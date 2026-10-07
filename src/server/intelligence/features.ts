import "server-only";
import { and, eq, gte, inArray, sql } from "drizzle-orm";
import type { Executor } from "../db/client";
import { customerAccounts, merchantSubscriptions, merchants, payments, sessions, shops, staffMembers, supportCases, syncOperations, users } from "../db/schema";

/**
 * Feature layer (Phase 18 §7–§8). Every feature has a versioned name
 * (`name_vN`), a written definition, its source, window, scope, refresh and
 * privacy class. A model records the feature versions it used on every
 * prediction, so a past result stays explainable after a definition changes:
 * a change is a new version (`_v2`), never an edit of `_v1`.
 *
 * Data quality (§6) is checked here, before anything becomes a signal:
 * reversed rows and reversal rows are excluded (the ledger is immutable, so a
 * correction is a pair of rows), rows dated in the future are excluded and
 * counted, device time is never used (offline rows keep server time), and a
 * ledger row whose account belongs to another shop makes the whole shop's
 * features unusable (status "unusable", no prediction). Quality is returned
 * with the features and stored with every prediction.
 */
export type PrivacyClass = "operational" | "relationship_financial" | "aggregate";

export interface FeatureDef {
  key: string;
  definition: string;
  source: string;
  window: string;
  scope: "customer_account" | "shop";
  refresh: string;
  privacy: PrivacyClass;
}

export const FEATURES: readonly FeatureDef[] = [
  { key: "repayment_intervals_v1", definition: "Days between consecutive repayments (server time), excluding reversed and reversal rows", source: "ledger_transactions (type payment)", window: "365 days", scope: "customer_account", refresh: "daily job / on read", privacy: "relationship_financial" },
  { key: "days_since_last_payment_v1", definition: "Days from the last repayment to the snapshot time; if none, from the first credit", source: "ledger_transactions", window: "all", scope: "customer_account", refresh: "daily job / on read", privacy: "relationship_financial" },
  { key: "outstanding_minor_v1", definition: "Balance after the last ledger row at or before the snapshot time (MAD minor units)", source: "ledger_transactions.balance_after_minor", window: "point in time", scope: "customer_account", refresh: "daily job / on read", privacy: "relationship_financial" },
  { key: "credit_utilization_v1", definition: "outstanding_minor_v1 / credit limit, when the merchant set a limit", source: "customer_accounts.credit_limit_minor", window: "point in time", scope: "customer_account", refresh: "daily job / on read", privacy: "relationship_financial" },
  { key: "partial_payment_share_v1", definition: "Share of repayments that left a balance above zero", source: "ledger_transactions", window: "365 days", scope: "customer_account", refresh: "daily job / on read", privacy: "relationship_financial" },
  { key: "tx_7d_v1", definition: "Credits + repayments recorded in the last 7 days, excluding reversed and reversal rows", source: "ledger_transactions", window: "7 days", scope: "shop", refresh: "daily job", privacy: "aggregate" },
  { key: "tx_prev_7d_v1", definition: "Same as tx_7d_v1 for days 8–14", source: "ledger_transactions", window: "7 days", scope: "shop", refresh: "daily job", privacy: "aggregate" },
  { key: "tx_30d_v1", definition: "Same as tx_7d_v1 over 30 days", source: "ledger_transactions", window: "30 days", scope: "shop", refresh: "daily job", privacy: "aggregate" },
  { key: "days_since_last_tx_v1", definition: "Days since the last credit or repayment (any, not reversal)", source: "ledger_transactions", window: "all", scope: "shop", refresh: "daily job", privacy: "aggregate" },
  { key: "active_customers_30d_v1", definition: "Distinct accounts with a credit or repayment in 30 days", source: "ledger_transactions", window: "30 days", scope: "shop", refresh: "daily job", privacy: "aggregate" },
  { key: "customers_total_v1", definition: "Accounts in the carnet", source: "customer_accounts", window: "point in time", scope: "shop", refresh: "daily job", privacy: "aggregate" },
  { key: "days_since_staff_seen_v1", definition: "Days since any active staff member's session was last seen", source: "sessions × staff_members", window: "all", scope: "shop", refresh: "daily job", privacy: "operational" },
  { key: "sync_refused_14d_v1", definition: "Offline operations refused in 14 days", source: "sync_operations", window: "14 days", scope: "shop", refresh: "daily job", privacy: "operational" },
  { key: "open_support_cases_v1", definition: "Support cases not closed", source: "support_cases", window: "point in time", scope: "shop", refresh: "daily job", privacy: "operational" },
  { key: "subscription_status_v1", definition: "The organization's subscription status", source: "merchant_subscriptions", window: "point in time", scope: "shop", refresh: "daily job", privacy: "operational" },
  { key: "digital_payment_success_30d_v1", definition: "Succeeded / terminal online payments in 30 days (null below 5 terminal)", source: "payments", window: "30 days", scope: "shop", refresh: "daily job", privacy: "aggregate" },
  { key: "shop_age_days_v1", definition: "Days since the shop was created", source: "shops", window: "point in time", scope: "shop", refresh: "daily job", privacy: "operational" },
] as const;

export const featureKeys = (scope: FeatureDef["scope"]) => FEATURES.filter((f) => f.scope === scope).map((f) => f.key);

const DAY = 86_400_000;
const days = (a: Date, b: Date) => (a.getTime() - b.getTime()) / DAY;
const round1 = (x: number) => Math.round(x * 10) / 10;

export interface Quality {
  status: "ok" | "degraded" | "unusable";
  rows: number;
  excludedReversed: number;
  excludedReversals: number;
  excludedFuture: number;
  offlineSkewed: number;
  crossTenant: number;
}

interface LedgerRow {
  accountId: string;
  type: string;
  amountMinor: number;
  balanceAfterMinor: number;
  at: Date;
  clientRecordedAt: Date | null;
  isReversal: boolean;
  reversed: boolean;
  crossTenant: boolean;
}

export interface CustomerHistory {
  accountId: string;
  /** Repayment times (server), ascending, quality-filtered. */
  payments: { at: Date; balanceAfterMinor: number }[];
  firstCreditAt: Date | null;
  /** Every usable row, ascending: balance as of any time. */
  rows: { at: Date; balanceAfterMinor: number }[];
  creditLimitMinor: number | null;
}

/**
 * The shop's relationship histories (all accounts) with a quality report.
 * One query; the shop's own rows only. `until` lets a backtest replay history.
 */
export async function shopHistories(db: Executor, shopId: string, opts: { now?: Date; sinceDays?: number } = {}): Promise<{ histories: Map<string, CustomerHistory>; quality: Quality }> {
  const now = opts.now ?? new Date();
  const since = new Date(now.getTime() - (opts.sinceDays ?? 400) * DAY);
  const raw = (
    (await db.execute(sql`
      select l.account_id as "accountId", l.type::text as type, l.amount_minor as "amountMinor", l.balance_after_minor as "balanceAfterMinor",
             l.created_at as at, l.client_recorded_at as "clientRecordedAt", (l.reverses_transaction_id is not null) as "isReversal",
             exists (select 1 from ledger_transactions r where r.reverses_transaction_id = l.id) as reversed,
             (a.shop_id <> l.shop_id) as "crossTenant", a.credit_limit_minor as "limit"
      from ledger_transactions l
      join customer_accounts a on a.id = l.account_id
      where l.shop_id = ${shopId} and l.created_at >= ${since.toISOString()}::timestamptz
      order by l.account_id, l.account_seq`)) as unknown as { rows: (LedgerRow & { limit: number | null })[] }
  ).rows.map((r) => ({ ...r, at: new Date(r.at), clientRecordedAt: r.clientRecordedAt ? new Date(r.clientRecordedAt) : null, amountMinor: Number(r.amountMinor), balanceAfterMinor: Number(r.balanceAfterMinor), limit: r.limit === null ? null : Number(r.limit) }));

  const q: Quality = { status: "ok", rows: raw.length, excludedReversed: 0, excludedReversals: 0, excludedFuture: 0, offlineSkewed: 0, crossTenant: 0 };
  const histories = new Map<string, CustomerHistory>();
  const futureCut = now.getTime() + 5 * 60_000;
  for (const r of raw) {
    if (r.crossTenant) q.crossTenant++;
    if (r.clientRecordedAt && Math.abs(days(r.at, r.clientRecordedAt)) > 30) q.offlineSkewed++;
    let h = histories.get(r.accountId);
    if (!h) histories.set(r.accountId, (h = { accountId: r.accountId, payments: [], firstCreditAt: null, rows: [], creditLimitMinor: r.limit }));
    if (r.at.getTime() > futureCut) {
      q.excludedFuture++;
      continue;
    }
    // Balances follow every row (reversals included): it is the authoritative running balance.
    h.rows.push({ at: r.at, balanceAfterMinor: r.balanceAfterMinor });
    if (r.isReversal) {
      q.excludedReversals++;
      continue;
    }
    if (r.reversed) {
      q.excludedReversed++;
      continue;
    }
    if (r.type === "payment") h.payments.push({ at: r.at, balanceAfterMinor: r.balanceAfterMinor });
    else if (r.type === "credit" && !h.firstCreditAt) h.firstCreditAt = r.at;
  }
  if (q.crossTenant > 0) q.status = "unusable";
  else if (q.excludedFuture > 0 || (q.rows > 0 && q.offlineSkewed / q.rows > 0.2)) q.status = "degraded";
  return { histories, quality: q };
}

export interface CustomerFeatures {
  repayment_intervals_v1: number[];
  days_since_last_payment_v1: number | null;
  outstanding_minor_v1: number;
  credit_utilization_v1: number | null;
  partial_payment_share_v1: number | null;
}

/** Customer features as of `at` (only history at or before `at` is used: safe for backtests). */
export function customerFeatures(h: CustomerHistory, at: Date): CustomerFeatures {
  const t = at.getTime();
  const pays = h.payments.filter((p) => p.at.getTime() <= t && p.at.getTime() > t - 365 * DAY);
  const rows = h.rows.filter((r) => r.at.getTime() <= t);
  const intervals: number[] = [];
  for (let i = 1; i < pays.length; i++) intervals.push(round1(days(pays[i]!.at, pays[i - 1]!.at)));
  const last = pays.at(-1)?.at ?? null;
  const outstanding = rows.at(-1)?.balanceAfterMinor ?? 0;
  const anchor = last ?? (h.firstCreditAt && h.firstCreditAt.getTime() <= t ? h.firstCreditAt : null);
  return {
    repayment_intervals_v1: intervals,
    days_since_last_payment_v1: anchor ? round1(days(at, anchor)) : null,
    outstanding_minor_v1: outstanding,
    credit_utilization_v1: h.creditLimitMinor ? Math.round((outstanding / h.creditLimitMinor) * 1000) / 1000 : null,
    partial_payment_share_v1: pays.length ? Math.round((pays.filter((p) => p.balanceAfterMinor > 0).length / pays.length) * 1000) / 1000 : null,
  };
}

export interface ShopFeatures {
  shopId: string;
  merchantId: string;
  ownerLocale: string;
  tx_7d_v1: number;
  tx_prev_7d_v1: number;
  tx_30d_v1: number;
  days_since_last_tx_v1: number | null;
  active_customers_30d_v1: number;
  customers_total_v1: number;
  days_since_staff_seen_v1: number | null;
  sync_refused_14d_v1: number;
  open_support_cases_v1: number;
  subscription_status_v1: string | null;
  digital_payment_success_30d_v1: number | null;
  shop_age_days_v1: number;
}

/** Shop features for many shops at once (one query per source). Server time only; reversal pairs excluded. */
export async function shopFeatures(db: Executor, opts: { now?: Date; shopIds?: string[] } = {}): Promise<ShopFeatures[]> {
  const now = opts.now ?? new Date();
  const iso = (d: Date) => d.toISOString();
  const d7 = new Date(now.getTime() - 7 * DAY), d14 = new Date(now.getTime() - 14 * DAY), d30 = new Date(now.getTime() - 30 * DAY);
  const list = await db
    .select({ id: shops.id, merchantId: shops.merchantId, createdAt: shops.createdAt, locale: users.locale })
    .from(shops)
    .innerJoin(merchants, eq(merchants.id, shops.merchantId))
    .innerJoin(users, eq(users.id, merchants.ownerUserId))
    .where(and(inArray(merchants.status, ["active", "restricted"]), opts.shopIds ? inArray(shops.id, opts.shopIds) : undefined))
    .limit(10_000);
  if (!list.length) return [];
  const ids = list.map((s) => s.id);
  const idList = sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `);
  const [tx, cust, seen, sync, support, subs, pay] = await Promise.all([
    db.execute(sql`
      select l.shop_id as "shopId",
        count(*) filter (where l.created_at >= ${iso(d7)}::timestamptz)::int as t7,
        count(*) filter (where l.created_at >= ${iso(d14)}::timestamptz and l.created_at < ${iso(d7)}::timestamptz)::int as tp7,
        count(*) filter (where l.created_at >= ${iso(d30)}::timestamptz)::int as t30,
        count(distinct l.account_id) filter (where l.created_at >= ${iso(d30)}::timestamptz)::int as a30,
        max(l.created_at) as last
      from ledger_transactions l
      where l.shop_id in (${idList}) and l.created_at <= ${iso(now)}::timestamptz and l.type in ('credit','payment')
        and l.reverses_transaction_id is null
        and not exists (select 1 from ledger_transactions r where r.reverses_transaction_id = l.id)
      group by l.shop_id`) as unknown as Promise<{ rows: { shopId: string; t7: number; tp7: number; t30: number; a30: number; last: string | null }[] }>,
    db.select({ shopId: customerAccounts.shopId, n: sql<number>`count(*)::int` }).from(customerAccounts).where(and(inArray(customerAccounts.shopId, ids), sql`${customerAccounts.createdAt} <= ${iso(now)}::timestamptz`)).groupBy(customerAccounts.shopId),
    db
      .select({ shopId: staffMembers.shopId, last: sql<string | null>`max(${sessions.lastSeenAt})` })
      .from(staffMembers)
      .innerJoin(sessions, eq(sessions.userId, staffMembers.userId))
      .where(and(inArray(staffMembers.shopId, ids), eq(staffMembers.status, "active"), sql`${sessions.lastSeenAt} <= ${iso(now)}::timestamptz`))
      .groupBy(staffMembers.shopId),
    db.select({ shopId: syncOperations.shopId, n: sql<number>`count(*)::int` }).from(syncOperations).where(and(inArray(syncOperations.shopId, ids), eq(syncOperations.status, "rejected"), gte(syncOperations.lastReceivedAt, d14))).groupBy(syncOperations.shopId),
    db
      .select({ shopId: supportCases.shopId, n: sql<number>`count(*)::int` })
      .from(supportCases)
      .where(and(inArray(supportCases.shopId, ids), inArray(supportCases.status, ["open", "in_progress", "waiting_for_user", "waiting_for_provider"])))
      .groupBy(supportCases.shopId),
    db.select({ merchantId: merchantSubscriptions.merchantId, status: merchantSubscriptions.status }).from(merchantSubscriptions).where(inArray(merchantSubscriptions.merchantId, [...new Set(list.map((s) => s.merchantId))])),
    db
      .select({ shopId: payments.shopId, ok: sql<number>`count(*) filter (where ${payments.status} in ('succeeded','refunded'))::int`, terminal: sql<number>`count(*) filter (where ${payments.status} in ('succeeded','refunded','failed','cancelled','expired'))::int` })
      .from(payments)
      .where(and(inArray(payments.shopId, ids), gte(payments.createdAt, d30)))
      .groupBy(payments.shopId),
  ]);
  const txM = new Map(tx.rows.map((r) => [r.shopId, r]));
  const m = <T extends { shopId: string | null }>(rows: T[]) => new Map(rows.map((r) => [r.shopId!, r]));
  const custM = m(cust), seenM = m(seen), syncM = m(sync), supM = m(support), payM = m(pay);
  const subM = new Map(subs.map((s) => [s.merchantId, s.status]));
  const since = (v: string | null | undefined) => (v ? round1(days(now, new Date(v))) : null);
  return list.map((s) => {
    const t = txM.get(s.id);
    const p = payM.get(s.id);
    return {
      shopId: s.id,
      merchantId: s.merchantId,
      ownerLocale: s.locale,
      tx_7d_v1: t?.t7 ?? 0,
      tx_prev_7d_v1: t?.tp7 ?? 0,
      tx_30d_v1: t?.t30 ?? 0,
      days_since_last_tx_v1: since(t?.last),
      active_customers_30d_v1: t?.a30 ?? 0,
      customers_total_v1: custM.get(s.id)?.n ?? 0,
      days_since_staff_seen_v1: since(seenM.get(s.id)?.last),
      sync_refused_14d_v1: syncM.get(s.id)?.n ?? 0,
      open_support_cases_v1: supM.get(s.id)?.n ?? 0,
      subscription_status_v1: subM.get(s.merchantId) ?? null,
      digital_payment_success_30d_v1: p && p.terminal >= 5 ? Math.round((p.ok / p.terminal) * 1000) / 1000 : null,
      shop_age_days_v1: Math.floor(days(now, s.createdAt)),
    };
  });
}
