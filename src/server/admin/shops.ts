import "server-only";
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client";
import { customerAccounts, ledgerTransactions, merchants, sessions, shops, staffMembers, users } from "../db/schema";
import { AppError } from "../errors";
import type { Actor } from "../auth/context";
import { adminAudit, authorizeAdmin, requireAdminPermission, requireReason } from "./core";
import { maskPhone, merchantRef } from "./util";

/**
 * Shops and staff (Phase 7 §16–17). A shop's own status can only narrow what
 * its merchant may do: an active shop of a suspended merchant is still
 * blocked (see loadMerchantContext). Nothing here touches money.
 */
export async function shopDetail(db: Db, actor: Actor, shopId: string) {
  const admin = await authorizeAdmin(db, actor, "shop.view", { entityType: "shop", entityId: shopId, shopId });
  const [row] = await db.select({ shop: shops, merchantName: merchants.businessName, merchantStatus: merchants.status }).from(shops).innerJoin(merchants, eq(merchants.id, shops.merchantId)).where(eq(shops.id, shopId));
  if (!row) throw new AppError("NOT_FOUND");
  const staff = await db
    .select({ id: staffMembers.id, userId: staffMembers.userId, name: staffMembers.displayName, role: staffMembers.role, status: staffMembers.status, phone: users.phone, createdAt: staffMembers.createdAt })
    .from(staffMembers)
    .innerJoin(users, eq(users.id, staffMembers.userId))
    .where(eq(staffMembers.shopId, shopId));
  const [counts] = await db
    .select({
      customers: sql<number>`count(*)::int`,
      activeCustomers30: sql<number>`count(*) filter (where ${customerAccounts.lastActivityAt} >= now() - interval '30 days')::int`,
      outstandingMinor: sql<number>`coalesce(sum(${customerAccounts.balanceMinor}), 0)::bigint`,
    })
    .from(customerAccounts)
    .where(eq(customerAccounts.shopId, shopId));
  const recent = await db
    .select({ id: ledgerTransactions.id, reference: ledgerTransactions.reference, type: ledgerTransactions.type, amountMinor: ledgerTransactions.amountMinor, createdAt: ledgerTransactions.createdAt })
    .from(ledgerTransactions)
    .where(eq(ledgerTransactions.shopId, shopId))
    .orderBy(desc(ledgerTransactions.createdAt))
    .limit(10);
  await adminAudit(db, admin, { action: "admin.viewed", permission: "shop.view", entityType: "shop", entityId: shopId, shopId });
  const s = row.shop;
  return {
    shop: { id: s.id, name: s.name, status: s.status, area: s.addressArea, timezone: s.timezone, notifyCustomers: s.notifyCustomers, maxTransactionMinor: s.maxTransactionMinor, defaultCreditLimitMinor: s.defaultCreditLimitMinor, createdAt: s.createdAt },
    merchant: { id: s.merchantId, reference: merchantRef(s.merchantId), name: row.merchantName, status: row.merchantStatus },
    staff: staff.map((x) => ({ ...x, phone: maskPhone(x.phone, admin.adminRole) })),
    counts: { ...counts!, outstandingMinor: Number(counts!.outstandingMinor) },
    recent,
  };
}

export async function changeShopStatus(db: Db, actor: Actor, shopId: string, input: { status: "active" | "suspended"; reason: string; confirm: boolean }) {
  const admin = await authorizeAdmin(db, actor, "shop.suspend", { entityType: "shop", entityId: shopId, shopId });
  const reason = requireReason(input.reason);
  if (input.confirm !== true) throw new AppError("VALIDATION", { fields: { confirm: "required" } });
  const [s] = await db.select({ status: shops.status, merchantId: shops.merchantId }).from(shops).where(eq(shops.id, shopId));
  if (!s) throw new AppError("NOT_FOUND");
  if (s.status === "closed" || s.status === input.status) throw new AppError("CONFLICT", { reason: "transition", from: s.status, to: input.status });
  await db.transaction(async (tx) => {
    const done = await tx.update(shops).set({ status: input.status, updatedAt: new Date() }).where(and(eq(shops.id, shopId), eq(shops.status, s.status))).returning({ id: shops.id });
    if (!done.length) throw new AppError("CONFLICT", { reason: "changed_meanwhile" });
    await adminAudit(tx, admin, { action: "admin.shop_status_changed", permission: "shop.suspend", entityType: "shop", entityId: shopId, shopId, merchantId: s.merchantId, reason, metadata: { from: s.status, to: input.status } });
  });
  return { id: shopId, from: s.status, to: input.status };
}

/** Operational settings an admin may change. Never limits of individual customers, never money. */
export const adminShopUpdate = z
  .object({
    notifyCustomers: z.boolean().optional(),
    maxTransactionMinor: z.number().int().min(100).max(100_000_000).optional(),
    reason: z.string(),
  })
  .strict();

export async function updateShop(db: Db, actor: Actor, shopId: string, input: z.infer<typeof adminShopUpdate>) {
  const admin = await authorizeAdmin(db, actor, "shop.update", { entityType: "shop", entityId: shopId, shopId });
  const reason = requireReason(input.reason);
  const [s] = await db.select().from(shops).where(eq(shops.id, shopId));
  if (!s) throw new AppError("NOT_FOUND");
  const patch: Partial<typeof shops.$inferInsert> = {};
  if (input.notifyCustomers !== undefined) patch.notifyCustomers = input.notifyCustomers;
  if (input.maxTransactionMinor !== undefined) patch.maxTransactionMinor = input.maxTransactionMinor;
  if (!Object.keys(patch).length) throw new AppError("VALIDATION", { fields: { body: "empty" } });
  await db.update(shops).set({ ...patch, updatedAt: new Date() }).where(eq(shops.id, shopId));
  await adminAudit(db, admin, {
    action: "admin.shop_updated",
    permission: "shop.update",
    entityType: "shop",
    entityId: shopId,
    shopId,
    reason,
    metadata: { from: { notifyCustomers: s.notifyCustomers, maxTransactionMinor: s.maxTransactionMinor }, to: patch },
  });
  return { id: shopId, ...patch };
}

/**
 * Disable / re-enable a staff member (§17). Disabling also signs them out
 * everywhere; their offline queue is refused at sync (kept on the device).
 * The shop owner is never disabled this way: that is a merchant decision.
 */
export async function changeStaffStatus(db: Db, actor: Actor, staffId: string, input: { status: "active" | "suspended"; reason: string; confirm: boolean }) {
  const [m] = await db.select().from(staffMembers).where(eq(staffMembers.id, staffId));
  if (!m) throw new AppError("NOT_FOUND");
  const admin = await authorizeAdmin(db, actor, "staff.manage", { entityType: "staff_member", entityId: staffId, shopId: m.shopId });
  const reason = requireReason(input.reason);
  if (input.confirm !== true) throw new AppError("VALIDATION", { fields: { confirm: "required" } });
  if (m.role === "owner") throw new AppError("CONFLICT", { reason: "owner_use_merchant_status" });
  if (m.status === input.status || m.status === "closed") throw new AppError("CONFLICT", { reason: "transition", from: m.status, to: input.status });
  await db.transaction(async (tx) => {
    await tx.update(staffMembers).set({ status: input.status }).where(eq(staffMembers.id, staffId));
    if (input.status === "suspended") await tx.update(sessions).set({ revokedAt: new Date() }).where(and(eq(sessions.userId, m.userId), sql`${sessions.revokedAt} is null`));
    await adminAudit(tx, admin, { action: "admin.staff_status_changed", permission: "staff.manage", entityType: "staff_member", entityId: staffId, shopId: m.shopId, reason, metadata: { from: m.status, to: input.status, role: m.role, userId: m.userId } });
  });
  return { id: staffId, from: m.status, to: input.status };
}

export async function listShopStaff(db: Db, actor: Actor, shopId: string) {
  requireAdminPermission(actor, "staff.view");
  return db.select({ id: staffMembers.id, name: staffMembers.displayName, role: staffMembers.role, status: staffMembers.status }).from(staffMembers).where(eq(staffMembers.shopId, shopId));
}
