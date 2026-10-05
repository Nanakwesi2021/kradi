import "server-only";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { Executor } from "../db/client";
import { merchantSubscriptions, organizationMembers, regions, shops, staffMembers, subscriptionPlans } from "../db/schema";
import { AppError } from "../errors";

/**
 * Plan limits and entitlements — the one place they are decided (Phase 13
 * §26–§30). Billing account = the organization (`merchants` row) through
 * its `merchant_subscriptions` row; there is no second billing system.
 *
 * No subscription (every merchant today: Phase 10 billing collection is not
 * implemented) = the implicit single-shop plan below, which matches what
 * merchants could already do: one shop, no regions, staff not limited.
 *
 * Limits gate *growth* (new shop, region, invitation). They never block
 * operating an existing shop, and a billing problem never touches the
 * ledger, customers, balances or audit records (§30).
 */
export interface Limits {
  planId: string | null;
  maxShops: number;
  maxRegions: number;
  /** null = not limited. */
  maxStaff: number | null;
  billingStatus: "none" | "trialing" | "active" | "past_due" | "cancelled" | "paused";
}

export const IMPLICIT_PLAN: Omit<Limits, "billingStatus"> = { planId: null, maxShops: 1, maxRegions: 0, maxStaff: null };

export type Entitlement = "multi_shop" | "regions" | "org_reporting";
export type LimitKind = "shops" | "regions" | "staff";

export async function limitsFor(db: Executor, merchantId: string): Promise<Limits> {
  const [sub] = await db
    .select({ status: merchantSubscriptions.status, planId: subscriptionPlans.id, maxShops: subscriptionPlans.maxShops, maxRegions: subscriptionPlans.maxRegions, maxStaff: subscriptionPlans.maxStaffMembers, active: subscriptionPlans.isActive })
    .from(merchantSubscriptions)
    .innerJoin(subscriptionPlans, eq(subscriptionPlans.id, merchantSubscriptions.planId))
    .where(eq(merchantSubscriptions.merchantId, merchantId))
    .orderBy(desc(merchantSubscriptions.createdAt))
    .limit(1);
  if (!sub) return { ...IMPLICIT_PLAN, billingStatus: "none" };
  return { planId: sub.planId, maxShops: sub.maxShops, maxRegions: sub.maxRegions, maxStaff: sub.maxStaff, billingStatus: sub.status };
}

export function entitled(l: Limits, e: Entitlement): boolean {
  switch (e) {
    case "multi_shop":
      return l.maxShops > 1;
    case "regions":
      return l.maxRegions > 0;
    case "org_reporting":
      return true; // aggregates of one's own shops are always available; scope still applies
  }
}

/** Current usage, counted from the authoritative tables. */
export async function usage(db: Executor, merchantId: string) {
  const [[s], [r], [st]] = await Promise.all([
    db.select({ n: sql<number>`count(*)::int` }).from(shops).where(and(eq(shops.merchantId, merchantId), inArray(shops.status, ["active", "suspended"]))),
    db.select({ n: sql<number>`count(*)::int` }).from(regions).where(and(eq(regions.merchantId, merchantId), eq(regions.status, "active"))),
    db
      .select({ n: sql<number>`count(distinct ${staffMembers.userId})::int` })
      .from(staffMembers)
      .innerJoin(shops, eq(shops.id, staffMembers.shopId))
      .where(and(eq(shops.merchantId, merchantId), eq(staffMembers.status, "active"))),
  ]);
  const [om] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(organizationMembers)
    .where(and(eq(organizationMembers.merchantId, merchantId), eq(organizationMembers.status, "active"), sql`${organizationMembers.role} <> 'org_owner'`));
  return { shops: s?.n ?? 0, regions: r?.n ?? 0, staff: (st?.n ?? 0) + (om?.n ?? 0) };
}

/**
 * Throws FORBIDDEN with a stable reason when adding `by` more of `kind`
 * would exceed the plan, or when billing is not in good standing.
 */
export async function requireCapacity(db: Executor, merchantId: string, kind: LimitKind, by = 1) {
  const l = await limitsFor(db, merchantId);
  if (l.billingStatus === "past_due" || l.billingStatus === "cancelled" || l.billingStatus === "paused") {
    throw new AppError("FORBIDDEN", { reason: "billing_inactive", billingStatus: l.billingStatus });
  }
  const u = await usage(db, merchantId);
  const max = kind === "shops" ? l.maxShops : kind === "regions" ? l.maxRegions : l.maxStaff;
  if (max !== null && u[kind] + by > max) throw new AppError("FORBIDDEN", { reason: "plan_limit", limit: kind, max, used: u[kind] });
}
