import "server-only";
import { and, eq, gte, gt, inArray, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Executor } from "../db/client";
import { customerAccounts, disputes, intelligenceAnomalies, ledgerTransactions, notifications, syncDevices, syncOperations } from "../db/schema";
import { can } from "../auth/permissions";
import type { MerchantContext } from "../auth/context";
import { requirePermission } from "../auth/context";
import { AppError } from "../errors";
import { isEnabled } from "../admin/flags";
import { getSetting } from "../admin/settings";
import { evaluateReminder, reminderRecommendations } from "./reminders";
import { deployment } from "./registry";
import { customerFeatures, shopHistories } from "./features";
import { repaymentPattern } from "./repayment";

/**
 * Merchant insights and daily summary (Phase 12 §5–§7, §17–§18, §53).
 *
 * Deterministic and read-only. Every number is a query on the ledger or on
 * the operational tables the rest of the app already uses; nothing here is
 * estimated or generated. Each insight carries a kind (the UI renders it with
 * translated text), the facts that justify it, and a link to the records
 * behind it. No customer is ever labelled: only facts ("outstanding balance",
 * "last payment 45 days ago").
 */
export const INSIGHTS_VERSION = "insights/1";

/** 1 urgent · 2 financially relevant · 3 operationally important · 4 useful recommendation (§53). */
export type InsightPriority = 1 | 2 | 3 | 4;
export type InsightKind =
  | "failed_messages"
  | "open_disputes"
  | "sync_refused"
  | "sync_waiting"
  | "unusual_activity"
  | "overdue_customers"
  | "reminder_candidates"
  | "activity_down"
  /** Phase 18: customers later than their OWN usual repayment rhythm (repayment-pattern, only when ACTIVE). */
  | "behind_usual_pattern";

export interface Insight {
  kind: InsightKind;
  priority: InsightPriority;
  /** Facts used in the sentence, exactly as computed. */
  vars: Record<string, number>;
  href: string;
}

const DAY = 86_400_000;
const startOfDay = (tz: string, daysAgo = 0) => sql`(date_trunc('day', now() at time zone ${tz}) - make_interval(days => ${daysAgo})) at time zone ${tz}`;

/** TODAY block (§6): what happened today in the shop, in the shop's time zone. */
export async function dailySummary(db: Executor, ctx: MerchantContext) {
  const tz = ctx.shop.timezone;
  const r = alias(ledgerTransactions, "r");
  const notReversed = sql`not exists (select 1 from ${ledgerTransactions} ${r} where ${r.reversesTransactionId} = ${ledgerTransactions.id})`;
  const [today] = await db
    .select({
      creditMinor: sql<string>`coalesce(sum(${ledgerTransactions.amountMinor}) filter (where ${ledgerTransactions.type} = 'credit' and ${notReversed}), 0)`,
      credits: sql<number>`count(*) filter (where ${ledgerTransactions.type} = 'credit' and ${notReversed})::int`,
      paymentsMinor: sql<string>`coalesce(sum(${ledgerTransactions.amountMinor}) filter (where ${ledgerTransactions.type} = 'payment' and ${notReversed}), 0)`,
      payments: sql<number>`count(*) filter (where ${ledgerTransactions.type} = 'payment' and ${notReversed})::int`,
      payers: sql<number>`count(distinct ${ledgerTransactions.accountId}) filter (where ${ledgerTransactions.type} = 'payment' and ${notReversed})::int`,
    })
    .from(ledgerTransactions)
    .where(and(eq(ledgerTransactions.shopId, ctx.shop.id), gte(ledgerTransactions.createdAt, startOfDay(tz))));
  const showTotals = can(ctx.role, "totals.read");
  const [owing] = await db
    .select({
      n: sql<number>`count(*) filter (where ${customerAccounts.balanceMinor} > 0)::int`,
      total: sql<string>`coalesce(sum(${customerAccounts.balanceMinor}) filter (where ${customerAccounts.balanceMinor} > 0), 0)`,
    })
    .from(customerAccounts)
    .where(eq(customerAccounts.shopId, ctx.shop.id));
  const sync = await syncFacts(db, ctx.shop.id);
  return {
    creditsRecorded: { count: today?.credits ?? 0, minor: Number(today?.creditMinor ?? 0) },
    paymentsReceived: { count: today?.payments ?? 0, minor: Number(today?.paymentsMinor ?? 0), customers: today?.payers ?? 0 },
    customersOwing: owing?.n ?? 0,
    /** Only for roles allowed to see shop totals. */
    outstandingMinor: showTotals ? Number(owing?.total ?? 0) : null,
    pendingSync: sync.waiting,
    refusedSync: sync.refused,
  };
}

async function syncFacts(db: Executor, shopId: string) {
  const week = new Date(Date.now() - 7 * DAY);
  const [[dev], [ops]] = await Promise.all([
    db
      .select({ waiting: sql<number>`coalesce(sum(${syncDevices.queueSize}), 0)::int` })
      .from(syncDevices)
      .where(and(eq(syncDevices.shopId, shopId), gte(syncDevices.lastSeenAt, week))),
    db
      .select({ refused: sql<number>`count(*)::int` })
      .from(syncOperations)
      .where(and(eq(syncOperations.shopId, shopId), eq(syncOperations.status, "rejected"), gte(syncOperations.lastReceivedAt, week))),
  ]);
  return { waiting: dev?.waiting ?? 0, refused: ops?.refused ?? 0 };
}

/**
 * The few things worth the merchant's attention now, most important first,
 * capped by the `insights_max_visible` setting. Returns null when the
 * capability is switched off for this shop (the home page then shows the
 * classic dashboard only).
 */
export async function merchantInsights(db: Executor, ctx: MerchantContext, now = new Date()) {
  if (!(await isEnabled(db, "merchant_insights", ctx.shop.id))) return null;
  const max = await getSetting(db, "insights_max_visible");
  const week = new Date(now.getTime() - 7 * DAY);
  const out: Insight[] = [];

  const [[failed], [disp], sync, [unusual]] = await Promise.all([
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(notifications)
      .where(and(eq(notifications.shopId, ctx.shop.id), eq(notifications.status, "failed"), gte(notifications.createdAt, week))),
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(disputes)
      .where(and(eq(disputes.shopId, ctx.shop.id), sql`${disputes.status} in ('open','under_review')`)),
    syncFacts(db, ctx.shop.id),
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(intelligenceAnomalies)
      .where(
        and(
          eq(intelligenceAnomalies.shopId, ctx.shop.id),
          eq(intelligenceAnomalies.category, "transaction"),
          inArray(intelligenceAnomalies.status, ["open", "escalated"]),
          gte(intelligenceAnomalies.createdAt, week),
        ),
      ),
  ]);
  if ((disp?.n ?? 0) > 0) out.push({ kind: "open_disputes", priority: 1, vars: { n: disp!.n }, href: "/m/notifications" });
  if (sync.refused > 0) out.push({ kind: "sync_refused", priority: 1, vars: { n: sync.refused }, href: "/m/sync" });
  if ((unusual?.n ?? 0) > 0) out.push({ kind: "unusual_activity", priority: 2, vars: { n: unusual!.n }, href: "/m/activity" });

  if (can(ctx.role, "customer.read")) {
    const cutoff = new Date(now.getTime() - ctx.shop.overdueAfterDays * DAY);
    const [od] = await db
      .select({ n: sql<number>`count(*)::int`, total: sql<string>`coalesce(sum(${customerAccounts.balanceMinor}), 0)` })
      .from(customerAccounts)
      .where(
        and(
          eq(customerAccounts.shopId, ctx.shop.id),
          gt(customerAccounts.balanceMinor, 0),
          sql`coalesce(${customerAccounts.lastPaymentAt}, ${customerAccounts.createdAt}) < ${cutoff.toISOString()}::timestamptz`,
        ),
      );
    if ((od?.n ?? 0) > 0) {
      out.push({
        kind: "overdue_customers",
        priority: 2,
        // The amount is a total: only roles that may see totals get it.
        vars: can(ctx.role, "totals.read") ? { n: od!.n, days: ctx.shop.overdueAfterDays, minor: Number(od!.total) } : { n: od!.n, days: ctx.shop.overdueAfterDays },
        href: "/m/carnet?filter=overdue",
      });
    }
  }
  if ((failed?.n ?? 0) > 0) out.push({ kind: "failed_messages", priority: 3, vars: { n: failed!.n }, href: "/m/notifications" });
  if (sync.waiting > 0) out.push({ kind: "sync_waiting", priority: 3, vars: { n: sync.waiting }, href: "/m/sync" });

  if (can(ctx.role, "reminder.send") && (await isEnabled(db, "smart_reminders", ctx.shop.id))) {
    const recs = await reminderRecommendations(db, ctx.shop.id, { limit: 3, now });
    if (recs.length) out.push({ kind: "reminder_candidates", priority: 4, vars: { n: recs.length }, href: "/m/carnet?filter=owing" });
  }

  // Shown only once the model is promoted from shadow (registry). Facts: count only; the list is in the carnet.
  if (can(ctx.role, "customer.read") && (await deployment(db, "repayment-pattern")).active === "repayment-pattern/1") {
    const { histories, quality } = await shopHistories(db, ctx.shop.id, { now });
    if (quality.status !== "unusable") {
      let behind = 0;
      for (const h of histories.values()) if (repaymentPattern(customerFeatures(h, now)).status === "behind_pattern") behind++;
      if (behind > 0) out.push({ kind: "behind_usual_pattern", priority: 3, vars: { n: behind }, href: "/m/carnet?filter=owing" });
    }
  }

  const trend = await activityTrend(db, ctx.shop.id, now);
  if (trend.previous >= 10 && trend.current * 2 < trend.previous) {
    out.push({ kind: "activity_down", priority: 4, vars: { current: trend.current, previous: trend.previous }, href: "/m/activity" });
  }

  out.sort((a, b) => a.priority - b.priority);
  return { version: INSIGHTS_VERSION, total: out.length, items: out.slice(0, max) };
}

/** Ledger rows recorded in the last 7 days vs the 7 days before (§16, §18). */
export async function activityTrend(db: Executor, shopId: string, now = new Date()) {
  const a = new Date(now.getTime() - 7 * DAY);
  const b = new Date(now.getTime() - 14 * DAY);
  const [row] = await db
    .select({
      current: sql<number>`count(*) filter (where ${ledgerTransactions.createdAt} >= ${a.toISOString()}::timestamptz)::int`,
      previous: sql<number>`count(*) filter (where ${ledgerTransactions.createdAt} < ${a.toISOString()}::timestamptz)::int`,
    })
    .from(ledgerTransactions)
    .where(and(eq(ledgerTransactions.shopId, shopId), gte(ledgerTransactions.createdAt, b), sql`${ledgerTransactions.createdAt} <= ${now.toISOString()}::timestamptz`));
  return { current: row?.current ?? 0, previous: row?.previous ?? 0 };
}

/**
 * Customer operational facts (§7): balance, last payment, activity, recent
 * history, reminder eligibility. No score, no label, no prediction.
 */
export async function customerFacts(db: Executor, ctx: MerchantContext, accountId: string, now = new Date()) {
  await requirePermission(db, ctx, "customer.read");
  const [acc] = await db
    .select({
      balanceMinor: customerAccounts.balanceMinor,
      lastPaymentAt: customerAccounts.lastPaymentAt,
      lastActivityAt: customerAccounts.lastActivityAt,
      createdAt: customerAccounts.createdAt,
    })
    .from(customerAccounts)
    .where(and(eq(customerAccounts.id, accountId), eq(customerAccounts.shopId, ctx.shop.id)));
  if (!acc) throw new AppError("NOT_FOUND");
  const since = new Date(now.getTime() - 90 * DAY);
  const r = alias(ledgerTransactions, "r");
  const notReversed = sql`not exists (select 1 from ${ledgerTransactions} ${r} where ${r.reversesTransactionId} = ${ledgerTransactions.id})`;
  const [h] = await db
    .select({
      payments: sql<number>`count(*) filter (where ${ledgerTransactions.type} = 'payment' and ${notReversed})::int`,
      paidMinor: sql<string>`coalesce(sum(${ledgerTransactions.amountMinor}) filter (where ${ledgerTransactions.type} = 'payment' and ${notReversed}), 0)`,
      credits: sql<number>`count(*) filter (where ${ledgerTransactions.type} = 'credit' and ${notReversed})::int`,
      creditMinor: sql<string>`coalesce(sum(${ledgerTransactions.amountMinor}) filter (where ${ledgerTransactions.type} = 'credit' and ${notReversed}), 0)`,
    })
    .from(ledgerTransactions)
    .where(and(eq(ledgerTransactions.shopId, ctx.shop.id), eq(ledgerTransactions.accountId, accountId), gte(ledgerTransactions.createdAt, since)));
  const days = (d: Date | null) => (d ? Math.floor((now.getTime() - d.getTime()) / DAY) : null);
  const since0 = acc.lastPaymentAt ?? acc.createdAt;
  const reminder = acc.balanceMinor > 0 && can(ctx.role, "reminder.send") ? await evaluateReminder(db, ctx.shop.id, accountId, { now }) : null;
  return {
    balanceMinor: acc.balanceMinor,
    paymentOverdue: acc.balanceMinor > 0 && now.getTime() - since0.getTime() > ctx.shop.overdueAfterDays * DAY,
    daysSinceLastPayment: days(acc.lastPaymentAt),
    daysSinceLastActivity: days(acc.lastActivityAt),
    last90Days: { payments: h?.payments ?? 0, paidMinor: Number(h?.paidMinor ?? 0), credits: h?.credits ?? 0, creditMinor: Number(h?.creditMinor ?? 0) },
    reminder: reminder ? { allowed: reminder.allowed, reasons: reminder.reasons, remindersLast30Days: reminder.facts.remindersLast30Days } : null,
  };
}
