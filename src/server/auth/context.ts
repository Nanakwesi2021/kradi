import "server-only";
import { and, eq } from "drizzle-orm";
import type { Locale } from "@/i18n/config";
import type { Executor } from "../db/client";
import { merchants, shops, staffMembers } from "../db/schema";
import { AppError } from "../errors";
import { can, type Permission, type StaffRole } from "./permissions";
import { writeAudit } from "../domain/audit";
import type { AdminRole } from "../admin/rbac";

/** An authenticated person. Authentication says nothing about authorization. */
export interface Actor {
  userId: string;
  phone: string;
  name: string | null;
  locale: Locale;
  /** Platform administration role, if any (Phase 7). Not a shop role. */
  adminRole: AdminRole | null;
  sessionId: string;
  requestId: string;
  /** When this session was opened and last re-proved (admin session rules, Phase 7 §54). */
  sessionCreatedAt?: Date;
  reauthenticatedAt?: Date | null;
  /** Phase 13: shop chosen with the shop switcher, stored on the server-side session. Never trusted alone. */
  activeShopId?: string | null;
}

export interface ShopSettings {
  id: string;
  name: string;
  merchantId: string;
  currency: "MAD";
  timezone: string;
  defaultCreditLimitMinor: number | null;
  overdueAfterDays: number;
  allowOwnerOverLimit: boolean;
  notifyCustomers: boolean;
  maxTransactionMinor: number;
  /** restricted: merchant under restriction (Phase 7 §12): reads and payments only. */
  status: "active" | "suspended" | "closed" | "restricted";
  /** Phase 13: optional region of the shop's organization. */
  regionId?: string | null;
  /** Phase 19: synthetic partner-testing shop. */
  isSandbox?: boolean;
}

/** An actor acting inside one shop, with a verified staff role there. */
export interface MerchantContext extends Actor {
  shop: ShopSettings;
  role: StaffRole;
  staffName: string;
}

/**
 * Resolves the shop the actor works in. The shop id is never taken from the
 * request: it comes from the actor's own active staff memberships. With
 * several memberships (Phase 13 multi-shop), the session's active shop is
 * used **only if** it is still one of them; otherwise the oldest membership.
 */
export async function loadMerchantContext(db: Executor, actor: Actor): Promise<MerchantContext | null> {
  const rows = await db
    .select({ staff: staffMembers, shop: shops, merchantStatus: merchants.status })
    .from(staffMembers)
    .innerJoin(shops, eq(shops.id, staffMembers.shopId))
    .innerJoin(merchants, eq(merchants.id, shops.merchantId))
    .where(and(eq(staffMembers.userId, actor.userId), eq(staffMembers.status, "active")))
    .orderBy(staffMembers.createdAt)
    .limit(50);
  const preferred = actor.activeShopId ? rows.find((r) => r.shop.id === actor.activeShopId) : undefined;
  rows.unshift(...(preferred ? [preferred] : []));
  const row = rows[0];
  if (!row) return null;
  // Merchant lifecycle wins over the shop's own status (Phase 7 §12–13).
  const m = row.merchantStatus;
  const shopStatus: ShopSettings["status"] =
    m === "active" ? row.shop.status : m === "restricted" ? (row.shop.status === "active" ? "restricted" : row.shop.status) : "suspended";
  return {
    ...actor,
    role: row.staff.role,
    staffName: row.staff.displayName,
    shop: {
      id: row.shop.id,
      name: row.shop.name,
      merchantId: row.shop.merchantId,
      currency: "MAD",
      timezone: row.shop.timezone,
      defaultCreditLimitMinor: row.shop.defaultCreditLimitMinor,
      overdueAfterDays: row.shop.overdueAfterDays,
      allowOwnerOverLimit: row.shop.allowOwnerOverLimit,
      notifyCustomers: row.shop.notifyCustomers,
      maxTransactionMinor: row.shop.maxTransactionMinor,
      status: shopStatus,
      regionId: row.shop.regionId,
      isSandbox: row.shop.isSandbox,
    },
  };
}

/** Throws FORBIDDEN and records the denial in the audit log. */
export async function requirePermission(db: Executor, ctx: MerchantContext, permission: Permission): Promise<void> {
  if (can(ctx.role, permission)) return;
  await writeAudit(db, {
    shopId: ctx.shop.id,
    actorUserId: ctx.userId,
    action: "authz.denied",
    entityType: "permission",
    entityId: permission,
    requestId: ctx.requestId,
    metadata: { role: ctx.role },
  });
  throw new AppError("FORBIDDEN", { permission });
}

/**
 * Write operations are refused while a shop or merchant is suspended. A
 * restricted merchant may still do what `allowRestricted` permits
 * (collecting payments, Phase 7 §12): debt can go down, never up.
 */
export function requireActiveShop(ctx: MerchantContext, opts: { allowRestricted?: boolean } = {}): void {
  if (ctx.shop.status === "active") return;
  if (ctx.shop.status === "restricted" && opts.allowRestricted) return;
  throw new AppError("FORBIDDEN", { reason: ctx.shop.status === "restricted" ? "merchant_restricted" : "shop_suspended" });
}
