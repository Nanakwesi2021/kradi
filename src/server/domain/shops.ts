import "server-only";
import { and, asc, eq } from "drizzle-orm";
import type { CreateShopInput, ShopSettingsInput } from "@/lib/validation";
import type { Db, Executor } from "../db/client";
import { merchants, organizationMembers, shops, staffMembers, users } from "../db/schema";
import { AppError, isUniqueViolation } from "../errors";
import { requirePermission, type Actor, type MerchantContext } from "../auth/context";
import { writeAudit } from "./audit";
import { clearActiveShop, revokeDevices } from "../org/shops";

/** Onboarding: creates the merchant tenant, its shop and the owner membership atomically. */
export async function createShopForOwner(db: Db, actor: Actor, input: CreateShopInput) {
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select({ id: staffMembers.id })
      .from(staffMembers)
      .where(and(eq(staffMembers.userId, actor.userId), eq(staffMembers.status, "active")))
      .limit(1);
    // Onboarding creates a person's first organization. Further shops are
    // added inside that organization (Phase 13, src/server/org/shops.ts).
    if (existing) throw new AppError("CONFLICT", { reason: "already_has_shop" });

    await tx.update(users).set({ name: input.ownerName, updatedAt: new Date() }).where(eq(users.id, actor.userId));
    const [merchant] = await tx
      .insert(merchants)
      .values({ ownerUserId: actor.userId, businessName: input.shopName })
      .returning();
    const [shop] = await tx
      .insert(shops)
      .values({
        merchantId: merchant!.id,
        name: input.shopName,
        addressArea: input.area || null,
        defaultCreditLimitMinor: input.defaultCreditLimitMinor,
        notifyCustomers: input.notifyCustomers,
      })
      .returning();
    await tx.insert(staffMembers).values({
      shopId: shop!.id,
      userId: actor.userId,
      role: "owner",
      displayName: input.ownerName,
    });
    // Phase 13: the person who onboards owns the organization (invisible to a single-shop merchant).
    await tx.insert(organizationMembers).values({ merchantId: merchant!.id, userId: actor.userId, role: "org_owner", createdBy: actor.userId });
    await writeAudit(tx, {
      shopId: shop!.id,
      actorUserId: actor.userId,
      action: "shop.created",
      entityType: "shop",
      entityId: shop!.id,
      requestId: actor.requestId,
    });
    return { shopId: shop!.id };
  });
}

export async function updateShopSettings(db: Db, ctx: MerchantContext, input: ShopSettingsInput) {
  await requirePermission(db, ctx, "shop.settings");
  const patch = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined));
  if (Object.keys(patch).length === 0) return { updated: false };
  return db.transaction(async (tx) => {
    const [before] = await tx.select().from(shops).where(eq(shops.id, ctx.shop.id)).limit(1);
    await tx
      .update(shops)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(shops.id, ctx.shop.id));
    await writeAudit(tx, {
      shopId: ctx.shop.id,
      actorUserId: ctx.userId,
      action: "shop.settings_changed",
      entityType: "shop",
      entityId: ctx.shop.id,
      requestId: ctx.requestId,
      metadata: {
        before: Object.fromEntries(Object.keys(patch).map((k) => [k, before?.[k as keyof typeof before] ?? null])),
        after: patch,
      },
    });
    return { updated: true };
  });
}

export async function listStaff(db: Executor, ctx: MerchantContext) {
  await requirePermission(db, ctx, "staff.manage");
  return db
    .select({
      id: staffMembers.id,
      userId: staffMembers.userId,
      name: staffMembers.displayName,
      role: staffMembers.role,
      status: staffMembers.status,
      phone: users.phone,
      createdAt: staffMembers.createdAt,
    })
    .from(staffMembers)
    .innerJoin(users, eq(users.id, staffMembers.userId))
    .where(eq(staffMembers.shopId, ctx.shop.id))
    .orderBy(asc(staffMembers.createdAt));
}

/** Adds a staff member by phone. They sign in with their own OTP; no password is shared. */
export async function addStaff(db: Db, ctx: MerchantContext, input: { name: string; phone: string; role: "staff" | "manager" }) {
  await requirePermission(db, ctx, "staff.manage");
  try {
    return await db.transaction(async (tx) => {
      const [user] = await tx
        .insert(users)
        .values({ phone: input.phone, name: input.name })
        .onConflictDoUpdate({ target: users.phone, set: { updatedAt: new Date() } })
        .returning({ id: users.id });
      const [member] = await tx
        .insert(staffMembers)
        .values({ shopId: ctx.shop.id, userId: user!.id, role: input.role, displayName: input.name })
        .returning({ id: staffMembers.id });
      await writeAudit(tx, {
        shopId: ctx.shop.id,
        actorUserId: ctx.userId,
        action: "staff.added",
        entityType: "staff_member",
        entityId: member!.id,
        requestId: ctx.requestId,
        metadata: { role: input.role },
      });
      return { id: member!.id };
    });
  } catch (e) {
    if (isUniqueViolation(e, "staff_shop_user_uq")) throw new AppError("CONFLICT", { reason: "already_staff" });
    throw e;
  }
}

/** Removal is a status change, never a delete: their past operations keep their author. */
export async function removeStaff(db: Db, ctx: MerchantContext, staffId: string) {
  await requirePermission(db, ctx, "staff.manage");
  return db.transaction(async (tx) => {
    const [m] = await tx
      .select()
      .from(staffMembers)
      .where(and(eq(staffMembers.id, staffId), eq(staffMembers.shopId, ctx.shop.id)))
      .limit(1);
    if (!m) throw new AppError("NOT_FOUND");
    if (m.role === "owner") throw new AppError("FORBIDDEN", { reason: "cannot_remove_owner" });
    await tx.update(staffMembers).set({ status: "suspended" }).where(eq(staffMembers.id, staffId));
    // Phase 13: their devices can no longer sync for this shop, and it stops being their active shop.
    await revokeDevices(tx, m.userId, [ctx.shop.id]);
    await clearActiveShop(tx, m.userId, [ctx.shop.id]);
    await writeAudit(tx, {
      shopId: ctx.shop.id,
      actorUserId: ctx.userId,
      action: "staff.removed",
      entityType: "staff_member",
      entityId: staffId,
      requestId: ctx.requestId,
    });
    return { removed: true };
  });
}
