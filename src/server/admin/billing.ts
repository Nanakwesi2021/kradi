import "server-only";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client";
import { merchantSubscriptions, merchants, subscriptionPlans } from "../db/schema";
import { AppError } from "../errors";
import type { Actor } from "../auth/context";
import { adminAudit, authorizeAdmin, requireAdminPermission, requireReason } from "./core";
import { limitsFor, usage } from "../org/entitlements";

/**
 * Plans and organization subscriptions (Phase 13 §26–§30), on the existing
 * Phase 10 tables. The billing account is the organization (`merchants`).
 * No payment collection exists yet (Phase 10 not implemented): status is set
 * by a platform admin with `billing.manage` (step-up, reason, audit). A
 * status change never touches customers, the ledger, balances or audit
 * records; past_due / cancelled / paused only block growth (new shops,
 * regions, invitations) through entitlements.ts.
 */
export const planInput = z
  .object({
    name: z.string().trim().min(2).max(60),
    priceMonthlyMinor: z.number().int().min(0).max(100_000_000),
    maxShops: z.number().int().min(1).max(10_000),
    maxRegions: z.number().int().min(0).max(1_000),
    maxStaffMembers: z.number().int().min(1).max(100_000),
    maxActiveCustomers: z.number().int().min(1).max(10_000_000),
    isActive: z.boolean(),
    reason: z.string(),
  })
  .strict();

export async function upsertPlan(db: Db, actor: Actor, id: string, input: z.infer<typeof planInput>) {
  const admin = await authorizeAdmin(db, actor, "billing.manage", { entityType: "subscription_plan", entityId: id });
  const reason = requireReason(input.reason);
  if (!/^[a-z0-9_-]{2,32}$/.test(id)) throw new AppError("VALIDATION", { fields: { id: "invalid" } });
  const { reason: _r, ...values } = input;
  void _r;
  const [before] = await db.select().from(subscriptionPlans).where(eq(subscriptionPlans.id, id));
  await db.insert(subscriptionPlans).values({ id, ...values, currency: "MAD" }).onConflictDoUpdate({ target: subscriptionPlans.id, set: values });
  await adminAudit(db, admin, { action: "admin.plan_changed", permission: "billing.manage", entityType: "subscription_plan", entityId: id, reason, metadata: { before: before ?? null, after: values } });
  return { id, ...values };
}

export const subscriptionInput = z
  .object({ planId: z.string().min(2).max(32), status: z.enum(["trialing", "active", "past_due", "cancelled", "paused"]), reason: z.string() })
  .strict();

export async function setSubscription(db: Db, actor: Actor, merchantId: string, input: z.infer<typeof subscriptionInput>) {
  const admin = await authorizeAdmin(db, actor, "billing.manage", { entityType: "merchant", entityId: merchantId });
  const reason = requireReason(input.reason);
  const [m] = await db.select({ id: merchants.id }).from(merchants).where(eq(merchants.id, merchantId));
  if (!m) throw new AppError("NOT_FOUND");
  const [plan] = await db.select().from(subscriptionPlans).where(eq(subscriptionPlans.id, input.planId));
  if (!plan || !plan.isActive) throw new AppError("VALIDATION", { fields: { planId: "unknown" } });
  const [current] = await db.select().from(merchantSubscriptions).where(eq(merchantSubscriptions.merchantId, merchantId)).orderBy(desc(merchantSubscriptions.createdAt)).limit(1);
  const now = new Date();
  if (current) {
    await db
      .update(merchantSubscriptions)
      .set({ planId: input.planId, status: input.status, cancelledAt: input.status === "cancelled" ? now : null, updatedAt: now })
      .where(eq(merchantSubscriptions.id, current.id));
  } else {
    await db.insert(merchantSubscriptions).values({ merchantId, planId: input.planId, status: input.status, currentPeriodStartsAt: now });
  }
  await adminAudit(db, admin, {
    action: "admin.subscription_changed",
    permission: "billing.manage",
    entityType: "merchant",
    entityId: merchantId,
    merchantId,
    reason,
    metadata: { from: current ? { planId: current.planId, status: current.status } : null, to: { planId: input.planId, status: input.status } },
  });
  return { merchantId, planId: input.planId, status: input.status };
}

export async function merchantBilling(db: Db, actor: Actor, merchantId: string) {
  requireAdminPermission(actor, "merchant.view");
  return { limits: await limitsFor(db, merchantId), usage: await usage(db, merchantId), plans: await db.select().from(subscriptionPlans) };
}
