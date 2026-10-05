import "server-only";
import { and, eq, gte, inArray, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { customerAccounts, ledgerTransactions, merchantSubscriptions, merchants, notifications, sessions, shops, staffMembers, supportCases, syncOperations } from "../db/schema";
import type { Actor } from "../auth/context";
import { requireAdminPermission } from "../admin/core";

/**
 * Merchant churn intelligence (Phase 12 §16–§18). Improves the Phase 11
 * rule (days since last transaction) with several explainable signals.
 *
 * Statistical prediction is NOT used: KREDI has no labelled history of
 * merchants who churned (pilot stage), so a trained model could not be
 * evaluated (§57) and is not deployed. Each signal below is a written rule;
 * the level is the count of signals that fired, and every reason is shown.
 * The output is "risk", never a certainty, and it triggers nothing — a
 * person decides on any outreach.
 */
export const CHURN_MODEL_VERSION = "churn-rules/1";

export type ChurnLevel = "LOW" | "MEDIUM" | "HIGH";
export type ChurnReason =
  | { code: "activity_declined"; current: number; previous: number; changePct: number }
  | { code: "no_activity"; days: number }
  | { code: "no_recent_login"; days: number }
  | { code: "onboarding_incomplete"; customers: number }
  | { code: "open_support_issues"; open: number }
  | { code: "sync_problems"; refused: number }
  | { code: "subscription_at_risk"; status: string }
  | { code: "messages_failing"; failed: number; total: number };

/** The success recommendation that matches each reason (§18). Factual, actionable, short. */
export const RECOMMENDATION: Record<ChurnReason["code"], string> = {
  activity_declined: "Your shop has recorded fewer transactions this week. Review your customer list and make sure recent repayments are recorded.",
  no_activity: "No transactions were recorded recently. A short call can check whether the merchant needs help using KREDI.",
  no_recent_login: "Nobody from the shop signed in recently. Check whether the phone or account access is the problem.",
  onboarding_incomplete: "Few customers are in the carnet. Help the merchant add their regular customers.",
  open_support_issues: "The merchant has open support cases. Resolve them before any other outreach.",
  sync_problems: "Offline operations from this shop were refused. Check Sync operations and help the merchant resend them.",
  subscription_at_risk: "The subscription needs attention (payment or cancellation). Billing follow-up is a person's decision.",
  messages_failing: "Many customer messages are failing. Check the phone numbers on file and the messaging provider.",
};

const DAY = 86_400_000;

export interface ChurnAssessment {
  merchantId: string;
  shopId: string;
  shopName: string;
  level: ChurnLevel;
  reasons: ChurnReason[];
  recommendations: string[];
  modelVersion: string;
  /** Data window the assessment used. */
  window: { from: string; to: string };
}

export function churnLevel(reasons: ChurnReason[]): ChurnLevel {
  const strong = reasons.some((r) => r.code === "no_activity" && r.days >= 21) || reasons.some((r) => r.code === "activity_declined" && r.changePct <= -75);
  if (strong || reasons.length >= 3) return "HIGH";
  if (reasons.length >= 1) return "MEDIUM";
  return "LOW";
}

/** One query per signal, computed for many shops at once. */
export async function assessChurn(db: Db, opts: { now?: Date; shopIds?: string[]; limit?: number } = {}): Promise<ChurnAssessment[]> {
  const now = opts.now ?? new Date();
  const d7 = new Date(now.getTime() - 7 * DAY);
  const d14 = new Date(now.getTime() - 14 * DAY);
  const d30 = new Date(now.getTime() - 30 * DAY);
  const shopRows = await db
    .select({ id: shops.id, name: shops.name, merchantId: shops.merchantId, createdAt: shops.createdAt })
    .from(shops)
    .innerJoin(merchants, eq(merchants.id, shops.merchantId))
    .where(and(inArray(merchants.status, ["active", "restricted"]), opts.shopIds ? inArray(shops.id, opts.shopIds) : undefined))
    .limit(opts.limit ?? 5_000);
  if (!shopRows.length) return [];
  const ids = shopRows.map((s) => s.id);
  const nowIso = now.toISOString();

  const [tx, cust, logins, support, sync, subs, msgs] = await Promise.all([
    db
      .select({
        shopId: ledgerTransactions.shopId,
        cur: sql<number>`count(*) filter (where ${ledgerTransactions.createdAt} >= ${d7.toISOString()}::timestamptz)::int`,
        prev: sql<number>`count(*) filter (where ${ledgerTransactions.createdAt} < ${d7.toISOString()}::timestamptz and ${ledgerTransactions.createdAt} >= ${d14.toISOString()}::timestamptz)::int`,
        last: sql<string | null>`max(${ledgerTransactions.createdAt})`,
      })
      .from(ledgerTransactions)
      .where(and(inArray(ledgerTransactions.shopId, ids), sql`${ledgerTransactions.createdAt} <= ${nowIso}::timestamptz`))
      .groupBy(ledgerTransactions.shopId),
    db.select({ shopId: customerAccounts.shopId, n: sql<number>`count(*)::int` }).from(customerAccounts).where(inArray(customerAccounts.shopId, ids)).groupBy(customerAccounts.shopId),
    db
      .select({ shopId: staffMembers.shopId, last: sql<string | null>`max(${sessions.lastSeenAt})` })
      .from(staffMembers)
      .innerJoin(sessions, eq(sessions.userId, staffMembers.userId))
      .where(and(inArray(staffMembers.shopId, ids), eq(staffMembers.status, "active")))
      .groupBy(staffMembers.shopId),
    db
      .select({ shopId: supportCases.shopId, n: sql<number>`count(*)::int` })
      .from(supportCases)
      .where(and(inArray(supportCases.shopId, ids), inArray(supportCases.status, ["open", "in_progress", "waiting_for_user", "waiting_for_provider"])))
      .groupBy(supportCases.shopId),
    db
      .select({ shopId: syncOperations.shopId, n: sql<number>`count(*)::int` })
      .from(syncOperations)
      .where(and(inArray(syncOperations.shopId, ids), eq(syncOperations.status, "rejected"), gte(syncOperations.lastReceivedAt, d14)))
      .groupBy(syncOperations.shopId),
    db
      .select({ merchantId: merchantSubscriptions.merchantId, status: merchantSubscriptions.status })
      .from(merchantSubscriptions)
      .where(inArray(merchantSubscriptions.merchantId, shopRows.map((s) => s.merchantId))),
    db
      .select({ shopId: notifications.shopId, total: sql<number>`count(*)::int`, failed: sql<number>`count(*) filter (where ${notifications.status} = 'failed')::int` })
      .from(notifications)
      .where(and(inArray(notifications.shopId, ids), gte(notifications.createdAt, d30)))
      .groupBy(notifications.shopId),
  ]);
  const by = <T extends { shopId: string | null }>(rows: T[]) => new Map(rows.map((r) => [r.shopId!, r]));
  const txM = by(tx), custM = by(cust), loginM = by(logins), supM = by(support), syncM = by(sync), msgM = by(msgs);
  const subM = new Map(subs.map((s) => [s.merchantId, s.status]));
  const days = (iso: string | null | undefined) => (iso ? Math.floor((now.getTime() - new Date(iso).getTime()) / DAY) : null);

  return shopRows.map((s) => {
    const reasons: ChurnReason[] = [];
    const ageDays = Math.floor((now.getTime() - s.createdAt.getTime()) / DAY);
    const t = txM.get(s.id);
    const lastTx = days(t?.last);
    if ((t?.prev ?? 0) >= 10 && (t?.cur ?? 0) <= (t?.prev ?? 0) * 0.5) {
      reasons.push({ code: "activity_declined", current: t!.cur, previous: t!.prev, changePct: Math.round(((t!.cur - t!.prev) / t!.prev) * 100) });
    }
    if (ageDays >= 7 && (lastTx === null || lastTx >= 10)) reasons.push({ code: "no_activity", days: lastTx ?? ageDays });
    const login = days(loginM.get(s.id)?.last);
    if (ageDays >= 7 && (login === null || login >= 14)) reasons.push({ code: "no_recent_login", days: login ?? ageDays });
    if (ageDays >= 14 && (custM.get(s.id)?.n ?? 0) < 5) reasons.push({ code: "onboarding_incomplete", customers: custM.get(s.id)?.n ?? 0 });
    if ((supM.get(s.id)?.n ?? 0) > 0) reasons.push({ code: "open_support_issues", open: supM.get(s.id)!.n });
    if ((syncM.get(s.id)?.n ?? 0) >= 3) reasons.push({ code: "sync_problems", refused: syncM.get(s.id)!.n });
    const sub = subM.get(s.merchantId);
    if (sub === "past_due" || sub === "cancelled" || sub === "paused") reasons.push({ code: "subscription_at_risk", status: sub });
    const m = msgM.get(s.id);
    if (m && m.total >= 10 && m.failed / m.total >= 0.3) reasons.push({ code: "messages_failing", failed: m.failed, total: m.total });
    return {
      merchantId: s.merchantId,
      shopId: s.id,
      shopName: s.name,
      level: churnLevel(reasons),
      reasons,
      recommendations: [...new Set(reasons.map((r) => RECOMMENDATION[r.code]))],
      modelVersion: CHURN_MODEL_VERSION,
      window: { from: d30.toISOString(), to: nowIso },
    };
  });
}

/** Admin view: at-risk merchants first. */
export async function churnOverview(db: Db, actor: Actor, now = new Date()) {
  requireAdminPermission(actor, "intelligence.view");
  const all = await assessChurn(db, { now });
  const order: Record<ChurnLevel, number> = { HIGH: 0, MEDIUM: 1, LOW: 2 };
  const counts = { HIGH: 0, MEDIUM: 0, LOW: 0 } as Record<ChurnLevel, number>;
  for (const a of all) counts[a.level]++;
  return { counts, modelVersion: CHURN_MODEL_VERSION, items: all.filter((a) => a.level !== "LOW").sort((a, b) => order[a.level] - order[b.level]).slice(0, 100) };
}
