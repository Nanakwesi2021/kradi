import "server-only";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db, Executor } from "../db/client";
import { merchants, regions, sessions, shops, staffMembers, syncDevices } from "../db/schema";
import { AppError, isUniqueViolation } from "../errors";
import type { Actor } from "../auth/context";
import { writeAudit } from "../domain/audit";
import { requireCapacity } from "./entitlements";
import { requireOrgPermission, requireRegionInScope, requireShopInScope, type OrgContext } from "./scope";

/**
 * Multi-shop (Phase 13 §8, §19–§20, §22). Each shop keeps its own staff,
 * customers' accounts, ledger, devices and sync state: nothing here copies
 * or moves operational data between shops.
 */

/** Shops the caller can operate (active staff memberships). Used by the shop switcher. */
export async function myShops(db: Executor, actor: Actor) {
  return db
    .select({ shopId: shops.id, name: shops.name, role: staffMembers.role, merchantId: shops.merchantId, organization: merchants.businessName, shopStatus: shops.status, merchantStatus: merchants.status })
    .from(staffMembers)
    .innerJoin(shops, eq(shops.id, staffMembers.shopId))
    .innerJoin(merchants, eq(merchants.id, shops.merchantId))
    .where(and(eq(staffMembers.userId, actor.userId), eq(staffMembers.status, "active")))
    .orderBy(staffMembers.createdAt);
}

/**
 * Shop switcher. The chosen shop is stored on the server-side session and
 * used only while the caller is still active staff there (re-checked on
 * every request in loadMerchantContext). A foreign shop id is NOT_FOUND.
 */
export async function switchShop(db: Db, actor: Actor, shopId: string) {
  const mine = await myShops(db, actor);
  const target = mine.find((s) => s.shopId === shopId);
  if (!target) {
    await writeAudit(db, { shopId: null, actorUserId: actor.userId, action: "org.denied", entityType: "shop", entityId: shopId, requestId: actor.requestId, metadata: { permission: "shop.switch", reason: "not_staff" } });
    throw new AppError("NOT_FOUND");
  }
  await db.update(sessions).set({ activeShopId: shopId }).where(eq(sessions.id, actor.sessionId));
  await writeAudit(db, { shopId, actorUserId: actor.userId, action: "shop.switched", entityType: "shop", entityId: shopId, requestId: actor.requestId, metadata: { from: actor.activeShopId ?? null } });
  return { shopId, name: target.name };
}

export const createShopInput = z
  .object({
    name: z.string().trim().min(2).max(60),
    area: z.string().trim().max(80).optional(),
    regionId: z.string().uuid().optional(),
    /** Copy operational rules (limits, overdue days, notifications) from one of the organization's shops. */
    copyRulesFrom: z.string().uuid().optional(),
    ownerDisplayName: z.string().trim().min(1).max(60),
  })
  .strict();

/**
 * Adds a shop to the organization (§8). Plan limit checked centrally. The
 * creator becomes the new shop's owner-role staff member so they can operate
 * it; no customers, balances or devices are copied.
 */
export async function createShop(db: Db, ctx: OrgContext, input: z.infer<typeof createShopInput>) {
  await requireOrgPermission(db, ctx, "org.manage_shops");
  await requireCapacity(db, ctx.merchantId, "shops");
  if (input.regionId) await requireRegionInScope(db, ctx, input.regionId);
  const template = input.copyRulesFrom ? await requireShopInScope(db, ctx, input.copyRulesFrom) : null;
  const [rules] = template ? await db.select().from(shops).where(eq(shops.id, template.id)) : [undefined];
  return db.transaction(async (tx) => {
    const [shop] = await tx
      .insert(shops)
      .values({
        merchantId: ctx.merchantId,
        name: input.name,
        addressArea: input.area || null,
        regionId: input.regionId ?? null,
        ...(rules
          ? {
              timezone: rules.timezone,
              defaultCreditLimitMinor: rules.defaultCreditLimitMinor,
              overdueAfterDays: rules.overdueAfterDays,
              allowOwnerOverLimit: rules.allowOwnerOverLimit,
              notifyCustomers: rules.notifyCustomers,
              maxTransactionMinor: rules.maxTransactionMinor,
            }
          : {}),
      })
      .returning({ id: shops.id, name: shops.name });
    await tx.insert(staffMembers).values({ shopId: shop!.id, userId: ctx.actor.userId, role: "owner", displayName: input.ownerDisplayName });
    await writeAudit(tx, {
      shopId: shop!.id,
      actorUserId: ctx.actor.userId,
      action: "org.shop_created",
      entityType: "shop",
      entityId: shop!.id,
      requestId: ctx.actor.requestId,
      metadata: { merchantId: ctx.merchantId, regionId: input.regionId ?? null, copiedRulesFrom: template?.id ?? null, orgRole: ctx.role },
    });
    return shop!;
  });
}

export async function createRegion(db: Db, ctx: OrgContext, name: string) {
  await requireOrgPermission(db, ctx, "org.manage_regions");
  await requireCapacity(db, ctx.merchantId, "regions");
  try {
    const [r] = await db.insert(regions).values({ merchantId: ctx.merchantId, name: name.trim(), createdBy: ctx.actor.userId }).returning();
    await writeAudit(db, { shopId: null, actorUserId: ctx.actor.userId, action: "org.region_created", entityType: "region", entityId: r!.id, requestId: ctx.actor.requestId, metadata: { merchantId: ctx.merchantId, name: r!.name } });
    return r!;
  } catch (e) {
    if (isUniqueViolation(e, "regions_merchant_name_uq")) throw new AppError("CONFLICT", { reason: "region_exists" });
    throw e;
  }
}

/** Moves a shop into (or out of) a region of the same organization. Operational data is untouched. */
export async function assignShopRegion(db: Db, ctx: OrgContext, shopId: string, regionId: string | null) {
  await requireOrgPermission(db, ctx, "org.manage_regions");
  const shop = await requireShopInScope(db, ctx, shopId);
  if (regionId) await requireRegionInScope(db, ctx, regionId);
  await db.update(shops).set({ regionId, updatedAt: new Date() }).where(eq(shops.id, shop.id));
  await writeAudit(db, { shopId: shop.id, actorUserId: ctx.actor.userId, action: "org.shop_region_changed", entityType: "shop", entityId: shop.id, requestId: ctx.actor.requestId, metadata: { merchantId: ctx.merchantId, from: shop.regionId, to: regionId } });
  return { shopId: shop.id, regionId };
}

// ---------------------------------------------------------------- access revocation helpers (§17–§18, §36–§38)

/** Ends every session of a user (they must sign in again). Used when organization-level access is removed. */
export async function revokeUserSessions(db: Executor, userId: string) {
  const rows = await db.update(sessions).set({ revokedAt: new Date() }).where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt))).returning({ id: sessions.id });
  return rows.length;
}

/** Forgets a shop as the active shop of a user's sessions (the next request falls back to another membership, or none). */
export async function clearActiveShop(db: Executor, userId: string, shopIds: string[]) {
  if (!shopIds.length) return;
  await db.update(sessions).set({ activeShopId: null }).where(and(eq(sessions.userId, userId), inArray(sessions.activeShopId, shopIds)));
}

/** Revokes the user's devices for these shops: their queues stay on the device and can no longer be replayed there. */
export async function revokeDevices(db: Executor, userId: string, shopIds: string[]) {
  if (!shopIds.length) return 0;
  const rows = await db
    .update(syncDevices)
    .set({ status: "revoked", revokedAt: sql`now()` })
    .where(and(eq(syncDevices.userId, userId), inArray(syncDevices.shopId, shopIds), eq(syncDevices.status, "active")))
    .returning({ id: syncDevices.id });
  return rows.length;
}
