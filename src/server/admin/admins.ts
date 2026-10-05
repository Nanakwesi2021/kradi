import "server-only";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { normalizeMoroccanMobile } from "@/lib/phone";
import type { Db } from "../db/client";
import { platformAdmins, sessions, users } from "../db/schema";
import { AppError } from "../errors";
import type { Actor } from "../auth/context";
import { adminAudit, authorizeAdmin, requireAdminPermission, requireReason } from "./core";
import { ADMIN_ROLES, permissionsOf, type AdminRole } from "./rbac";
import { maskPhone } from "./util";

/**
 * Who administers KREDI (Phase 7 §4, §17, §79). Only the platform owner can
 * grant or revoke roles, never to or for themselves, and the last owner
 * cannot be removed. A role change signs the person out everywhere so the
 * next session starts with the new role and the short admin lifetime.
 */
export async function listAdmins(db: Db, actor: Actor) {
  requireAdminPermission(actor, "admin.view");
  const rows = await db
    .select({ id: platformAdmins.id, userId: platformAdmins.userId, role: platformAdmins.role, status: platformAdmins.status, grantedAt: platformAdmins.grantedAt, revokedAt: platformAdmins.revokedAt, reason: platformAdmins.reason, name: users.name, phone: users.phone,
      lastLoginAt: sql<Date | null>`(select max(created_at) from sessions where user_id = ${platformAdmins.userId})`,
      activeSessions: sql<number>`(select count(*)::int from sessions where user_id = ${platformAdmins.userId} and revoked_at is null and expires_at > now())` })
    .from(platformAdmins)
    .innerJoin(users, eq(users.id, platformAdmins.userId))
    .orderBy(desc(platformAdmins.grantedAt))
    .limit(200);
  return {
    items: rows.map((r) => ({ ...r, phone: maskPhone(r.phone, actor.adminRole) })),
    roles: ADMIN_ROLES.map((r) => ({ role: r, permissions: permissionsOf(r) })),
  };
}

async function revokeSessions(db: Db, userId: string) {
  await db.update(sessions).set({ revokedAt: new Date() }).where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));
}

export async function grantRole(db: Db, actor: Actor, input: { phone: string; role: AdminRole; reason: string }) {
  const admin = await authorizeAdmin(db, actor, "admin.manage", { entityType: "platform_admin" });
  const reason = requireReason(input.reason);
  if (!(ADMIN_ROLES as readonly string[]).includes(input.role)) throw new AppError("VALIDATION", { fields: { role: "role" } });
  const phone = normalizeMoroccanMobile(input.phone);
  if (!phone) throw new AppError("VALIDATION", { fields: { phone: "phone" } });
  const [u] = await db.select({ id: users.id, status: users.status }).from(users).where(eq(users.phone, phone));
  // The person must have signed in once (proved the phone is theirs).
  if (!u || u.status !== "active") throw new AppError("NOT_FOUND");
  if (u.id === admin.userId) throw new AppError("FORBIDDEN", { reason: "self_grant" });
  const [current] = await db.select().from(platformAdmins).where(and(eq(platformAdmins.userId, u.id), eq(platformAdmins.status, "active")));
  if (current?.role === input.role) throw new AppError("CONFLICT", { reason: "same_role" });
  await db.transaction(async (tx) => {
    if (current) await tx.update(platformAdmins).set({ status: "revoked", revokedAt: new Date(), revokedBy: admin.userId }).where(eq(platformAdmins.id, current.id));
    await tx.insert(platformAdmins).values({ userId: u.id, role: input.role, reason, grantedBy: admin.userId });
    await adminAudit(tx, admin, { action: "admin.role_granted", permission: "admin.manage", entityType: "user", entityId: u.id, reason, metadata: { from: current?.role ?? null, to: input.role } });
  });
  await revokeSessions(db, u.id);
  return { userId: u.id, role: input.role, previous: current?.role ?? null };
}

export async function revokeRole(db: Db, actor: Actor, adminRowId: string, reasonRaw: string) {
  const admin = await authorizeAdmin(db, actor, "admin.manage", { entityType: "platform_admin", entityId: adminRowId });
  const reason = requireReason(reasonRaw);
  const [row] = await db.select().from(platformAdmins).where(eq(platformAdmins.id, adminRowId));
  if (!row || row.status !== "active") throw new AppError("NOT_FOUND");
  if (row.userId === admin.userId) throw new AppError("FORBIDDEN", { reason: "self_revoke" });
  if (row.role === "platform_owner") {
    const [owners] = await db.select({ n: sql<number>`count(*)::int` }).from(platformAdmins).where(and(eq(platformAdmins.role, "platform_owner"), eq(platformAdmins.status, "active")));
    if ((owners?.n ?? 0) <= 1) throw new AppError("CONFLICT", { reason: "last_owner" });
  }
  await db.update(platformAdmins).set({ status: "revoked", revokedAt: new Date(), revokedBy: admin.userId }).where(eq(platformAdmins.id, row.id));
  await adminAudit(db, admin, { action: "admin.role_revoked", permission: "admin.manage", entityType: "user", entityId: row.userId, reason, metadata: { role: row.role } });
  await revokeSessions(db, row.userId);
  return { id: row.id, revoked: true };
}

/**
 * Bootstrap only (CLI / tests): appoint the first platform owner when there
 * is none. Refuses once an owner exists, so it cannot be used to escalate.
 */
export async function bootstrapOwner(db: Db, userId: string) {
  const [owners] = await db.select({ n: sql<number>`count(*)::int` }).from(platformAdmins).where(and(eq(platformAdmins.role, "platform_owner"), eq(platformAdmins.status, "active")));
  if ((owners?.n ?? 0) > 0) throw new AppError("CONFLICT", { reason: "owner_exists" });
  await db.insert(platformAdmins).values({ userId, role: "platform_owner", reason: "bootstrap" });
}
