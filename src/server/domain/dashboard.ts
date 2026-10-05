import "server-only";
import { and, eq, gte, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { minor } from "@/lib/money";
import { dayKey } from "@/lib/dates";
import { can } from "../auth/permissions";
import type { MerchantContext } from "../auth/context";
import type { Executor } from "../db/client";
import { cashSales, customerAccounts, disputes, ledgerTransactions, notifications } from "../db/schema";
import { listShopLedger } from "./ledger";
import { searchAccounts } from "./customers";

/** Midnight "today" in the shop's timezone, computed by Postgres. */
const startOfDay = (tz: string, daysAgo = 0) =>
  sql`(date_trunc('day', now() at time zone ${tz}) - make_interval(days => ${daysAgo})) at time zone ${tz}`;

/**
 * Period totals. Definitions (documented in docs/financial-metrics.md):
 * - creditMinor: credits posted in the period that have not been reversed.
 *   A replacement created by a correction counts; the reversed original does not.
 * - collectedMinor: cash payments posted in the period that have not been reversed.
 * - cashMinor: cash sales recorded in the period.
 * - salesMinor: cashMinor + creditMinor.
 * Period = [start of day in the shop timezone − daysAgo, now].
 */
async function periodTotals(db: Executor, shopId: string, tz: string, daysAgo: number) {
  const since = startOfDay(tz, daysAgo);
  const r = alias(ledgerTransactions, "r");
  const notReversed = sql`not exists (select 1 from ${ledgerTransactions} ${r} where ${r.reversesTransactionId} = ${ledgerTransactions.id})`;
  const [ledger] = await db
    .select({
      credit: sql<string>`coalesce(sum(${ledgerTransactions.amountMinor}) filter (where ${ledgerTransactions.type} = 'credit' and ${notReversed}), 0)`,
      paid: sql<string>`coalesce(sum(${ledgerTransactions.amountMinor}) filter (where ${ledgerTransactions.type} = 'payment' and ${notReversed}), 0)`,
    })
    .from(ledgerTransactions)
    .where(and(eq(ledgerTransactions.shopId, shopId), gte(ledgerTransactions.createdAt, since)));
  const [cash] = await db
    .select({ s: sql<string>`coalesce(sum(${cashSales.amountMinor}), 0)` })
    .from(cashSales)
    .where(and(eq(cashSales.shopId, shopId), gte(cashSales.createdAt, since)));
  const creditMinor = Number(ledger?.credit ?? 0);
  const collectedMinor = Number(ledger?.paid ?? 0);
  const cashMinor = Number(cash?.s ?? 0);
  return { creditMinor, collectedMinor, cashMinor, salesMinor: minor.add(cashMinor, creditMinor) };
}

export async function getMerchantDashboard(db: Executor, ctx: MerchantContext) {
  const showTotals = can(ctx.role, "totals.read");
  const [outstanding] = showTotals
    ? await db
        .select({
          total: sql<string>`coalesce(sum(${customerAccounts.balanceMinor}) filter (where ${customerAccounts.balanceMinor} > 0), 0)`,
          owing: sql<number>`count(*) filter (where ${customerAccounts.balanceMinor} > 0)::int`,
          customers: sql<number>`count(*)::int`,
        })
        .from(customerAccounts)
        .where(eq(customerAccounts.shopId, ctx.shop.id))
    : [undefined];
  const today = await periodTotals(db, ctx.shop.id, ctx.shop.timezone, 0);
  const [overdue, nearLimit, recent, [openDisputes], [failedMessages]] = await Promise.all([
    searchAccounts(db, ctx, { filter: "overdue", limit: 3 }),
    searchAccounts(db, ctx, { filter: "near_limit", limit: 3 }),
    listShopLedger(db, ctx.shop.id, { limit: 5 }),
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(disputes)
      .where(and(eq(disputes.shopId, ctx.shop.id), sql`${disputes.status} in ('open','under_review')`)),
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(notifications)
      .where(and(eq(notifications.shopId, ctx.shop.id), eq(notifications.status, "failed"), gte(notifications.createdAt, sql`now() - interval '7 days'`))),
  ]);
  const seen = new Set<string>();
  const attention = [...overdue.items, ...nearLimit.items].filter((a) => !seen.has(a.id) && seen.add(a.id)).slice(0, 3);
  return {
    showTotals,
    outstandingMinor: outstanding ? Number(outstanding.total) : null,
    customersOwing: outstanding?.owing ?? null,
    customerCount: outstanding?.customers ?? null,
    today,
    attention,
    recent: recent.items,
    /** Things waiting for the merchant: customer disputes and messages that could not be sent (last 7 days). */
    pending: { disputes: openDisputes?.n ?? 0, failedMessages: failedMessages?.n ?? 0 },
  };
}

export async function getReports(db: Executor, ctx: MerchantContext, period: "today" | "7d" | "30d") {
  const daysAgo = period === "today" ? 0 : period === "7d" ? 6 : 29;
  const totals = await periodTotals(db, ctx.shop.id, ctx.shop.timezone, daysAgo);
  const [aging] = await db
    .select({
      outstanding: sql<string>`coalesce(sum(${customerAccounts.balanceMinor}) filter (where ${customerAccounts.balanceMinor} > 0), 0)`,
      a0: sql<string>`coalesce(sum(${customerAccounts.balanceMinor}) filter (where ${customerAccounts.balanceMinor} > 0 and coalesce(${customerAccounts.lastPaymentAt}, ${customerAccounts.createdAt}) >= now() - interval '30 days'), 0)`,
      a30: sql<string>`coalesce(sum(${customerAccounts.balanceMinor}) filter (where ${customerAccounts.balanceMinor} > 0 and coalesce(${customerAccounts.lastPaymentAt}, ${customerAccounts.createdAt}) < now() - interval '30 days' and coalesce(${customerAccounts.lastPaymentAt}, ${customerAccounts.createdAt}) >= now() - interval '60 days'), 0)`,
      a60: sql<string>`coalesce(sum(${customerAccounts.balanceMinor}) filter (where ${customerAccounts.balanceMinor} > 0 and coalesce(${customerAccounts.lastPaymentAt}, ${customerAccounts.createdAt}) < now() - interval '60 days'), 0)`,
    })
    .from(customerAccounts)
    .where(eq(customerAccounts.shopId, ctx.shop.id));
  return {
    period,
    ...totals,
    outstandingMinor: Number(aging?.outstanding ?? 0),
    // Aging is measured from the last payment (or account creation): an
    // approximation until per-charge allocation exists (documented, Phase 6).
    aging: { under30: Number(aging?.a0 ?? 0), from30to60: Number(aging?.a30 ?? 0), over60: Number(aging?.a60 ?? 0) },
  };
}

/** Credit given vs collected per day over the last 7 days (shop timezone). */
export async function getDailySeries(db: Executor, ctx: MerchantContext, days = 7) {
  const tz = ctx.shop.timezone;
  const day = sql<string>`to_char(${ledgerTransactions.createdAt} at time zone ${tz}, 'YYYY-MM-DD')`;
  const rows = await db
    .select({
      day,
      credit: sql<string>`coalesce(sum(${ledgerTransactions.amountMinor}) filter (where ${ledgerTransactions.type} = 'credit'), 0)`,
      paid: sql<string>`coalesce(sum(${ledgerTransactions.amountMinor}) filter (where ${ledgerTransactions.type} = 'payment'), 0)`,
    })
    .from(ledgerTransactions)
    .where(and(eq(ledgerTransactions.shopId, ctx.shop.id), gte(ledgerTransactions.createdAt, startOfDay(tz, days - 1))))
    .groupBy(day);
  const byDay = new Map(rows.map((r) => [r.day, r]));
  // Every day of the window, including days without activity, in shop time.
  const now = Date.now();
  return Array.from({ length: days }, (_, i) => {
    const day = dayKey(new Date(now - (days - 1 - i) * 86_400_000), tz);
    const r = byDay.get(day);
    return { day, creditMinor: Number(r?.credit ?? 0), collectedMinor: Number(r?.paid ?? 0) };
  });
}
