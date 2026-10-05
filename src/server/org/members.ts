import "server-only";
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db, Executor } from "../db/client";
import { invitations, organizationMembers, staffMembers, syncDevices, users } from "../db/schema";
import { AppError } from "../errors";
import type { Actor } from "../auth/context";
import { writeAudit } from "../domain/audit";
import { normalizeMoroccanMobile as normalizePhone } from "@/lib/phone";
import { randomToken, sha256 } from "../secret";
import { requireCapacity } from "./entitlements";
import { requireOrgPermission, requireRegionInScope, requireShopInScope, scopedShops, type OrgContext } from "./scope";
import { clearActiveShop, revokeDevices, revokeUserSessions } from "./shops";

/**
 * Organization staff (Phase 13 §11, §15–§18). Every change is a status
 * change or a new row: past ledger entries keep their author (`created_by`
 * is a user id, never a membership), and audit records are never touched.
 */
export const INVITE_TTL_MS = 7 * 24 * 3_600_000;

export const inviteInput = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("shop_staff"), phone: z.string().min(8).max(20), name: z.string().trim().min(1).max(60), role: z.enum(["manager", "staff"]), shopId: z.string().uuid() }).strict(),
  z.object({ kind: z.literal("org_member"), phone: z.string().min(8).max(20), name: z.string().trim().min(1).max(60), role: z.enum(["org_admin", "regional_manager", "org_finance"]), regionId: z.string().uuid().optional() }).strict(),
]);

/**
 * Creates an invitation with a role and scope fixed by the inviter. The
 * token is returned once (to share as a link) and stored hashed. Only the
 * invited phone number can accept it. An org_admin cannot invite another
 * org_admin (only the owner appoints administrators).
 */
export async function invite(db: Db, ctx: OrgContext, input: z.infer<typeof inviteInput>) {
  await requireOrgPermission(db, ctx, "org.manage_staff");
  const phone = normalizePhone(input.phone);
  if (!phone) throw new AppError("VALIDATION", { fields: { phone: "invalid" } });
  if (input.kind === "shop_staff") await requireShopInScope(db, ctx, input.shopId);
  else {
    if (input.role === "org_admin" && ctx.role !== "org_owner") throw new AppError("FORBIDDEN", { reason: "owner_only" });
    if (input.role === "regional_manager") {
      if (!input.regionId) throw new AppError("VALIDATION", { fields: { regionId: "required" } });
      await requireRegionInScope(db, ctx, input.regionId);
    } else if (input.regionId) throw new AppError("VALIDATION", { fields: { regionId: "not_allowed" } });
  }
  await requireCapacity(db, ctx.merchantId, "staff");
  const token = randomToken(32);
  const [row] = await db
    .insert(invitations)
    .values({
      merchantId: ctx.merchantId,
      kind: input.kind,
      role: input.role,
      shopId: input.kind === "shop_staff" ? input.shopId : null,
      regionId: input.kind === "org_member" ? (input.regionId ?? null) : null,
      phone,
      displayName: input.name,
      tokenHash: sha256(token),
      expiresAt: new Date(Date.now() + INVITE_TTL_MS),
      invitedBy: ctx.actor.userId,
    })
    .returning({ id: invitations.id, expiresAt: invitations.expiresAt });
  await writeAudit(db, {
    shopId: input.kind === "shop_staff" ? input.shopId : null,
    actorUserId: ctx.actor.userId,
    action: "org.invitation_created",
    entityType: "invitation",
    entityId: row!.id,
    requestId: ctx.actor.requestId,
    metadata: { merchantId: ctx.merchantId, kind: input.kind, role: input.role, regionId: input.kind === "org_member" ? (input.regionId ?? null) : null },
  });
  return { id: row!.id, token, expiresAt: row!.expiresAt };
}

/** Accepts an invitation as the signed-in user. The role and scope come from the invitation only. */
export async function acceptInvitation(db: Db, actor: Actor, token: string) {
  const [inv] = await db.select().from(invitations).where(eq(invitations.tokenHash, sha256(token)));
  // Unknown, used, revoked and other people's invitations all look the same.
  if (!inv || inv.status !== "pending" || inv.phone !== actor.phone) throw new AppError("NOT_FOUND");
  if (inv.expiresAt.getTime() < Date.now()) {
    await db.update(invitations).set({ status: "expired" }).where(eq(invitations.id, inv.id));
    throw new AppError("NOT_FOUND");
  }
  return db.transaction(async (tx) => {
    await tx.update(users).set({ name: sql`coalesce(${users.name}, ${inv.displayName})`, updatedAt: new Date() }).where(eq(users.id, actor.userId));
    if (inv.kind === "shop_staff") {
      await tx
        .insert(staffMembers)
        .values({ shopId: inv.shopId!, userId: actor.userId, role: inv.role as "manager" | "staff", displayName: inv.displayName })
        .onConflictDoUpdate({ target: [staffMembers.shopId, staffMembers.userId], set: { role: inv.role as "manager" | "staff", status: "active", displayName: inv.displayName } });
      await reactivateDevices(tx, actor.userId, [inv.shopId!], actor.requestId);
    } else {
      await tx
        .insert(organizationMembers)
        .values({ merchantId: inv.merchantId, userId: actor.userId, role: inv.role as "org_admin", regionId: inv.regionId, createdBy: inv.invitedBy })
        .onConflictDoUpdate({ target: [organizationMembers.merchantId, organizationMembers.userId], set: { role: inv.role as "org_admin", regionId: inv.regionId, status: "active", updatedAt: new Date() } });
    }
    await tx.update(invitations).set({ status: "accepted", acceptedBy: actor.userId, acceptedAt: new Date() }).where(eq(invitations.id, inv.id));
    await writeAudit(tx, {
      shopId: inv.shopId,
      actorUserId: actor.userId,
      action: "org.invitation_accepted",
      entityType: "invitation",
      entityId: inv.id,
      requestId: actor.requestId,
      metadata: { merchantId: inv.merchantId, kind: inv.kind, role: inv.role, regionId: inv.regionId },
    });
    return { kind: inv.kind, role: inv.role, shopId: inv.shopId, merchantId: inv.merchantId };
  });
}

export async function revokeInvitation(db: Db, ctx: OrgContext, invitationId: string) {
  await requireOrgPermission(db, ctx, "org.manage_staff");
  const rows = await db
    .update(invitations)
    .set({ status: "revoked" })
    .where(and(eq(invitations.id, invitationId), eq(invitations.merchantId, ctx.merchantId), eq(invitations.status, "pending")))
    .returning({ id: invitations.id });
  if (!rows.length) throw new AppError("NOT_FOUND");
  await writeAudit(db, { shopId: null, actorUserId: ctx.actor.userId, action: "org.invitation_revoked", entityType: "invitation", entityId: invitationId, requestId: ctx.actor.requestId, metadata: { merchantId: ctx.merchantId } });
  return { revoked: true };
}

/** Re-granting a shop is an explicit authorization: the user's devices for that shop may sync again (audited). */
async function reactivateDevices(db: Executor, userId: string, shopIds: string[], requestId: string | null) {
  const rows = await db
    .update(syncDevices)
    .set({ status: "active", revokedAt: null })
    .where(and(eq(syncDevices.userId, userId), inArray(syncDevices.shopId, shopIds), eq(syncDevices.status, "revoked")))
    .returning({ id: syncDevices.id, shopId: syncDevices.shopId });
  for (const d of rows) await writeAudit(db, { shopId: d.shopId, actorUserId: userId, action: "org.device_reactivated", entityType: "sync_device", entityId: d.id, requestId });
}

/** Staff and organization members in scope (no customer data). */
export async function listStaff(db: Executor, ctx: OrgContext) {
  await requireOrgPermission(db, ctx, "org.view");
  const shopList = await scopedShops(db, ctx);
  const ids = shopList.map((s) => s.id);
  const staff = ids.length
    ? await db
        .select({ id: staffMembers.id, userId: staffMembers.userId, shopId: staffMembers.shopId, name: staffMembers.displayName, role: staffMembers.role, status: staffMembers.status, createdAt: staffMembers.createdAt })
        .from(staffMembers)
        .where(inArray(staffMembers.shopId, ids))
        .orderBy(staffMembers.createdAt)
    : [];
  const members =
    ctx.role === "regional_manager"
      ? []
      : await db
          .select({ id: organizationMembers.id, userId: organizationMembers.userId, role: organizationMembers.role, regionId: organizationMembers.regionId, status: organizationMembers.status, name: users.name })
          .from(organizationMembers)
          .innerJoin(users, eq(users.id, organizationMembers.userId))
          .where(eq(organizationMembers.merchantId, ctx.merchantId));
  const pending =
    ctx.role === "org_owner" || ctx.role === "org_admin"
      ? await db
          .select({ id: invitations.id, kind: invitations.kind, role: invitations.role, shopId: invitations.shopId, regionId: invitations.regionId, name: invitations.displayName, expiresAt: invitations.expiresAt })
          .from(invitations)
          .where(and(eq(invitations.merchantId, ctx.merchantId), eq(invitations.status, "pending")))
      : [];
  return { shops: shopList, staff, members, pending };
}

/**
 * Transfer (§16): the membership in the old shop is suspended (history
 * kept), a membership in the new shop is created or reactivated with the
 * same role, the old shop's devices for that person are revoked and it
 * stops being their active shop. Owners are not transferred.
 */
export async function transferStaff(db: Db, ctx: OrgContext, staffMemberId: string, toShopId: string) {
  await requireOrgPermission(db, ctx, "org.manage_staff");
  const [m] = await db.select().from(staffMembers).where(eq(staffMembers.id, staffMemberId));
  if (!m) throw new AppError("NOT_FOUND");
  const from = await requireShopInScope(db, ctx, m.shopId);
  const to = await requireShopInScope(db, ctx, toShopId);
  if (m.role === "owner") throw new AppError("FORBIDDEN", { reason: "cannot_transfer_owner" });
  if (m.status !== "active" || from.id === to.id) throw new AppError("CONFLICT", { reason: "not_transferable" });
  return db.transaction(async (tx) => {
    await tx.update(staffMembers).set({ status: "suspended" }).where(eq(staffMembers.id, m.id));
    await tx
      .insert(staffMembers)
      .values({ shopId: to.id, userId: m.userId, role: m.role, displayName: m.displayName })
      .onConflictDoUpdate({ target: [staffMembers.shopId, staffMembers.userId], set: { role: m.role, status: "active" } });
    const revoked = await revokeDevices(tx, m.userId, [from.id]);
    await clearActiveShop(tx, m.userId, [from.id]);
    await reactivateDevices(tx, m.userId, [to.id], ctx.actor.requestId);
    await writeAudit(tx, {
      shopId: from.id,
      actorUserId: ctx.actor.userId,
      action: "org.staff_transferred",
      entityType: "staff_member",
      entityId: m.id,
      requestId: ctx.actor.requestId,
      metadata: { merchantId: ctx.merchantId, userId: m.userId, from: from.id, to: to.id, role: m.role, devicesRevoked: revoked },
    });
    return { from: from.id, to: to.id };
  });
}

/**
 * Offboarding (§17–§18). scope "shop": that shop only. scope "organization":
 * every shop of the organization in the caller's scope plus the organization
 * role, and all the person's sessions are revoked. Nothing is deleted.
 */
export async function offboard(db: Db, ctx: OrgContext, userId: string, input: { scope: "shop" | "organization"; shopId?: string }) {
  await requireOrgPermission(db, ctx, "org.manage_staff");
  if (userId === ctx.actor.userId) throw new AppError("FORBIDDEN", { reason: "cannot_offboard_self" });
  const [om] = await db.select().from(organizationMembers).where(and(eq(organizationMembers.merchantId, ctx.merchantId), eq(organizationMembers.userId, userId)));
  if (om?.role === "org_owner") throw new AppError("FORBIDDEN", { reason: "cannot_remove_owner" });
  if (om?.role === "org_admin" && ctx.role !== "org_owner") throw new AppError("FORBIDDEN", { reason: "owner_only" });
  let shopIds: string[];
  if (input.scope === "shop") {
    if (!input.shopId) throw new AppError("VALIDATION", { fields: { shopId: "required" } });
    shopIds = [(await requireShopInScope(db, ctx, input.shopId)).id];
  } else shopIds = (await scopedShops(db, ctx)).map((s) => s.id);
  const ownerRows = shopIds.length ? await db.select({ id: staffMembers.id }).from(staffMembers).where(and(eq(staffMembers.userId, userId), inArray(staffMembers.shopId, shopIds), eq(staffMembers.role, "owner"), eq(staffMembers.status, "active"))) : [];
  if (ownerRows.length && ctx.role !== "org_owner") throw new AppError("FORBIDDEN", { reason: "owner_only" });
  return db.transaction(async (tx) => {
    const suspended = shopIds.length
      ? await tx
          .update(staffMembers)
          .set({ status: "suspended" })
          .where(and(eq(staffMembers.userId, userId), inArray(staffMembers.shopId, shopIds), eq(staffMembers.status, "active")))
          .returning({ shopId: staffMembers.shopId })
      : [];
    if (!suspended.length && !(input.scope === "organization" && om && om.status === "active")) throw new AppError("NOT_FOUND");
    const devices = await revokeDevices(tx, userId, shopIds);
    await clearActiveShop(tx, userId, shopIds);
    let sessionsRevoked = 0;
    if (input.scope === "organization") {
      if (om) await tx.update(organizationMembers).set({ status: "suspended", updatedAt: new Date() }).where(eq(organizationMembers.id, om.id));
      sessionsRevoked = await revokeUserSessions(tx, userId);
    }
    await writeAudit(tx, {
      shopId: input.scope === "shop" ? shopIds[0]! : null,
      actorUserId: ctx.actor.userId,
      action: "org.staff_offboarded",
      entityType: "user",
      entityId: userId,
      requestId: ctx.actor.requestId,
      metadata: { merchantId: ctx.merchantId, scope: input.scope, shops: suspended.map((s) => s.shopId), devicesRevoked: devices, sessionsRevoked, orgRoleRemoved: input.scope === "organization" ? (om?.role ?? null) : null },
    });
    return { shops: suspended.map((s) => s.shopId), devicesRevoked: devices, sessionsRevoked };
  });
}

/** What the join page shows before accepting: organization name and role, only for the invited phone. */
export async function previewInvitation(db: Executor, actor: Actor, token: string) {
  const { merchants, shops } = await import("../db/schema");
  const [inv] = await db
    .select({ status: invitations.status, phone: invitations.phone, expiresAt: invitations.expiresAt, role: invitations.role, org: merchants.businessName, shop: shops.name })
    .from(invitations)
    .innerJoin(merchants, eq(merchants.id, invitations.merchantId))
    .leftJoin(shops, eq(shops.id, invitations.shopId))
    .where(eq(invitations.tokenHash, sha256(token)));
  if (!inv || inv.status !== "pending" || inv.phone !== actor.phone || inv.expiresAt.getTime() < Date.now()) return null;
  return { org: inv.org, shop: inv.shop, role: inv.role };
}
