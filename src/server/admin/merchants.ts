import "server-only";
import { and, desc, eq, inArray, lt, or, sql, type SQL } from "drizzle-orm";
import { normalizeMoroccanMobile } from "@/lib/phone";
import type { Db } from "../db/client";
import { auditLogs, customerAccounts, ledgerTransactions, merchants, payments, shops, staffMembers, users } from "../db/schema";
import { AppError } from "../errors";
import type { Actor } from "../auth/context";
import { adminAudit, authorizeAdmin, requireAdminPermission, requireReason } from "./core";
import { adminCan, type AdminPermission } from "./rbac";
import { ADMIN_PAGE, decodeCursor, encodeCursor, maskPhone, merchantRef, REF_PATTERN } from "./util";

export const MERCHANT_STATUSES = ["pending", "active", "restricted", "suspended", "deactivated", "rejected"] as const;
export type MerchantStatus = (typeof MERCHANT_STATUSES)[number];

/**
 * Allowed transitions (Phase 7 §12–15) and the permission each needs.
 * Deactivated and rejected are final: a new application starts over.
 */
export const MERCHANT_TRANSITIONS: Record<MerchantStatus, Partial<Record<MerchantStatus, AdminPermission>>> = {
  pending: { active: "merchant.reactivate", rejected: "merchant.suspend" },
  active: { restricted: "merchant.suspend", suspended: "merchant.suspend", deactivated: "merchant.suspend" },
  restricted: { active: "merchant.reactivate", suspended: "merchant.suspend", deactivated: "merchant.suspend" },
  suspended: { active: "merchant.reactivate", restricted: "merchant.reactivate", deactivated: "merchant.suspend" },
  deactivated: {},
  rejected: {},
};

/** What each status means for the merchant, their staff, customers and devices (§13, documented in architecture.md). */
export const MERCHANT_STATUS_EFFECTS: Record<MerchantStatus, { merchantApp: "full" | "read_and_collect" | "blocked"; sync: "accepted" | "payments_only" | "refused_kept"; onlinePayments: boolean }> = {
  pending: { merchantApp: "blocked", sync: "refused_kept", onlinePayments: false },
  active: { merchantApp: "full", sync: "accepted", onlinePayments: true },
  restricted: { merchantApp: "read_and_collect", sync: "payments_only", onlinePayments: true },
  suspended: { merchantApp: "blocked", sync: "refused_kept", onlinePayments: false },
  deactivated: { merchantApp: "blocked", sync: "refused_kept", onlinePayments: false },
  rejected: { merchantApp: "blocked", sync: "refused_kept", onlinePayments: false },
};

export interface MerchantSearch {
  q?: string;
  status?: string;
  cursor?: string | null;
  limit?: number;
}

/**
 * Server-side merchant search (§10): business name, shop name (contains,
 * case-insensitive), owner or staff phone (exact, normalised), merchant
 * reference (M-XXXXXXXX). One page; never the whole table.
 */
export async function searchMerchants(db: Db, actor: Actor, s: MerchantSearch) {
  requireAdminPermission(actor, "merchant.view");
  const conds: SQL[] = [];
  const q = s.q?.trim().slice(0, 80);
  if (q) {
    const ref = REF_PATTERN.exec(q);
    const phone = normalizeMoroccanMobile(q);
    if (ref && ref[1]!.toUpperCase() === "M") conds.push(sql`${merchants.id}::text like ${`${ref[2]!.toLowerCase()}%`}`);
    else if (phone) {
      conds.push(
        sql`${merchants.id} in (select s.merchant_id from shops s join staff_members sm on sm.shop_id = s.id join users u on u.id = sm.user_id where u.phone = ${phone})`,
      );
    } else {
      const like = `%${q.toLowerCase().replace(/[%_\\]/g, "")}%`;
      conds.push(or(sql`lower(${merchants.businessName}) like ${like}`, sql`${merchants.id} in (select merchant_id from shops where lower(name) like ${like})`)!);
    }
  }
  if (s.status && (MERCHANT_STATUSES as readonly string[]).includes(s.status)) conds.push(eq(merchants.status, s.status as MerchantStatus));
  const cur = decodeCursor(s.cursor);
  if (cur) conds.push(or(lt(merchants.createdAt, new Date(cur.at)), and(eq(merchants.createdAt, new Date(cur.at)), lt(merchants.id, cur.id)))!);
  const limit = Math.min(s.limit ?? ADMIN_PAGE, 100);
  const rows = await db
    .select({
      id: merchants.id,
      businessName: merchants.businessName,
      status: merchants.status,
      createdAt: merchants.createdAt,
      ownerName: users.name,
      ownerPhone: users.phone,
      shops: sql<number>`(select count(*)::int from shops s where s.merchant_id = ${merchants.id})`,
      customers: sql<number>`(select count(*)::int from customer_accounts ca join shops s on s.id = ca.shop_id where s.merchant_id = ${merchants.id})`,
    })
    .from(merchants)
    .innerJoin(users, eq(users.id, merchants.ownerUserId))
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(merchants.createdAt), desc(merchants.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  return {
    items: page.map((r) => ({ ...r, reference: merchantRef(r.id), ownerPhone: maskPhone(r.ownerPhone, actor.adminRole) })),
    next: rows.length > limit ? encodeCursor(page[page.length - 1]!.createdAt, page[page.length - 1]!.id) : null,
  };
}

export async function merchantDetail(db: Db, actor: Actor, merchantId: string) {
  const admin = await authorizeAdmin(db, actor, "merchant.view", { entityType: "merchant", entityId: merchantId });
  const [m] = await db
    .select({ merchant: merchants, ownerName: users.name, ownerPhone: users.phone })
    .from(merchants)
    .innerJoin(users, eq(users.id, merchants.ownerUserId))
    .where(eq(merchants.id, merchantId));
  if (!m) throw new AppError("NOT_FOUND");
  const shopRows = await db.select().from(shops).where(eq(shops.merchantId, merchantId)).orderBy(shops.createdAt);
  const shopIds = shopRows.map((s) => s.id);
  const inShops = (col: Parameters<typeof inArray>[0]) => (shopIds.length ? inArray(col, shopIds) : sql`false`);

  const staff = shopIds.length
    ? await db
        .select({
          id: staffMembers.id,
          shopId: staffMembers.shopId,
          userId: staffMembers.userId,
          name: staffMembers.displayName,
          role: staffMembers.role,
          status: staffMembers.status,
          phone: users.phone,
          lastLoginAt: sql<Date | null>`(select max(created_at) from sessions where user_id = ${staffMembers.userId})`,
          lastActivityAt: sql<Date | null>`(select max(created_at) from ledger_transactions where created_by = ${staffMembers.userId} and shop_id = ${staffMembers.shopId})`,
        })
        .from(staffMembers)
        .innerJoin(users, eq(users.id, staffMembers.userId))
        .where(inShops(staffMembers.shopId))
    : [];

  // Figures from the ledger and the ledger-maintained balances (see docs/reporting.md).
  const [money] = await db
    .select({
      customers: sql<number>`(select count(*)::int from customer_accounts where ${inShops(customerAccounts.shopId)})`,
      outstandingMinor: sql<number>`(select coalesce(sum(balance_minor), 0)::bigint from customer_accounts where ${inShops(customerAccounts.shopId)})`,
      tx30: sql<number>`count(*)::int`,
      credit30Minor: sql<number>`coalesce(sum(amount_minor) filter (where type = 'credit'), 0)::bigint`,
      payment30Minor: sql<number>`coalesce(sum(amount_minor) filter (where type = 'payment'), 0)::bigint`,
    })
    .from(ledgerTransactions)
    .where(and(inShops(ledgerTransactions.shopId), sql`${ledgerTransactions.createdAt} >= now() - interval '30 days'`));
  const [pay] = await db
    .select({
      total: sql<number>`count(*)::int`,
      succeeded: sql<number>`count(*) filter (where status in ('succeeded','refunded'))::int`,
      failed: sql<number>`count(*) filter (where status in ('failed','cancelled','expired'))::int`,
      review: sql<number>`count(*) filter (where ledger_status = 'needs_review')::int`,
    })
    .from(payments)
    .where(inShops(payments.shopId));
  const recent = await db
    .select({ id: ledgerTransactions.id, reference: ledgerTransactions.reference, type: ledgerTransactions.type, amountMinor: ledgerTransactions.amountMinor, source: ledgerTransactions.source, createdAt: ledgerTransactions.createdAt, shopId: ledgerTransactions.shopId })
    .from(ledgerTransactions)
    .where(inShops(ledgerTransactions.shopId))
    .orderBy(desc(ledgerTransactions.createdAt))
    .limit(10);
  const statusHistory = await db
    .select({ action: auditLogs.action, actorUserId: auditLogs.actorUserId, metadata: auditLogs.metadata, createdAt: auditLogs.createdAt })
    .from(auditLogs)
    .where(and(eq(auditLogs.action, "admin.merchant_status_changed"), eq(auditLogs.entityId, merchantId)))
    .orderBy(desc(auditLogs.createdAt))
    .limit(20);
  const security = adminCan(admin.adminRole, "security.view")
    ? await db
        .select({ action: auditLogs.action, entityType: auditLogs.entityType, metadata: auditLogs.metadata, createdAt: auditLogs.createdAt })
        .from(auditLogs)
        .where(and(inShops(auditLogs.shopId), inArray(auditLogs.action, ["authz.denied", "qr.rejected", "transaction.rejected"])))
        .orderBy(desc(auditLogs.createdAt))
        .limit(10)
    : null;
  await adminAudit(db, admin, { action: "admin.viewed", permission: "merchant.view", entityType: "merchant", entityId: merchantId, merchantId });
  return {
    merchant: { ...m.merchant, reference: merchantRef(m.merchant.id), ownerName: m.ownerName, ownerPhone: maskPhone(m.ownerPhone, admin.adminRole) },
    allowedTransitions: Object.entries(MERCHANT_TRANSITIONS[m.merchant.status]).filter(([, p]) => adminCan(admin.adminRole, p!)).map(([to]) => to as MerchantStatus),
    effects: MERCHANT_STATUS_EFFECTS[m.merchant.status],
    shops: shopRows.map((s) => ({ id: s.id, name: s.name, status: s.status, timezone: s.timezone, createdAt: s.createdAt })),
    staff: staff.map((s) => ({ ...s, phone: maskPhone(s.phone, admin.adminRole) })),
    figures: { ...money!, outstandingMinor: Number(money!.outstandingMinor), credit30Minor: Number(money!.credit30Minor), payment30Minor: Number(money!.payment30Minor) },
    onlinePayments: pay!,
    subscription: null as null, // no subscription model exists yet (documented: NOT APPLICABLE)
    recent,
    statusHistory,
    security,
  };
}

/**
 * Status change with permission, step-up, reason, explicit confirmation and
 * audit (§13, §15). Effects follow from the status itself: every request
 * re-reads it (merchant app, API, offline sync), so a device that was offline
 * cannot bypass it — its queued operations are refused at sync, kept on the
 * device and recorded server-side for review (§14).
 */
export async function changeMerchantStatus(db: Db, actor: Actor, merchantId: string, input: { status: string; reason: string; confirm: boolean }) {
  const [m] = await db.select().from(merchants).where(eq(merchants.id, merchantId));
  if (!m) throw new AppError("NOT_FOUND");
  if (!(MERCHANT_STATUSES as readonly string[]).includes(input.status)) throw new AppError("VALIDATION", { fields: { status: "status" } });
  const to = input.status as MerchantStatus;
  const permission = MERCHANT_TRANSITIONS[m.status][to];
  if (!permission) throw new AppError("CONFLICT", { reason: "transition", from: m.status, to });
  const admin = await authorizeAdmin(db, actor, permission, { entityType: "merchant", entityId: merchantId });
  const reason = requireReason(input.reason);
  if (input.confirm !== true) throw new AppError("VALIDATION", { fields: { confirm: "required" } });
  const now = new Date();
  await db.transaction(async (tx) => {
    // Compare-and-set on the previous status: two admins cannot both "win".
    const updated = await tx
      .update(merchants)
      .set({ status: to, statusReason: reason, statusChangedAt: now, updatedAt: now })
      .where(and(eq(merchants.id, merchantId), eq(merchants.status, m.status)))
      .returning({ id: merchants.id });
    if (!updated.length) throw new AppError("CONFLICT", { reason: "changed_meanwhile" });
    await adminAudit(tx, admin, {
      action: "admin.merchant_status_changed",
      permission,
      entityType: "merchant",
      entityId: merchantId,
      merchantId,
      reason,
      metadata: { from: m.status, to },
    });
  });
  // A deactivated merchant's people are signed out everywhere.
  if (to === "deactivated") {
    await db.execute(sql`update sessions set revoked_at = now() where revoked_at is null and user_id in (
      select sm.user_id from staff_members sm join shops s on s.id = sm.shop_id where s.merchant_id = ${merchantId})`);
  }
  return { id: merchantId, from: m.status, to };
}

