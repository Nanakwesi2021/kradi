import "server-only";
import { and, eq } from "drizzle-orm";
import type { Executor } from "../db/client";
import { merchants, organizationMembers, regions, shops } from "../db/schema";
import { AppError } from "../errors";
import type { Actor } from "../auth/context";
import { writeAudit } from "../domain/audit";

/**
 * Organization role × scope (Phase 13 §11–§14).
 *
 *   PLATFORM (admin console, Phase 7 roles)
 *     → ORGANIZATION (org_owner, org_admin, org_finance: scope = the organization)
 *       → REGION (regional_manager: scope = one region)
 *         → SHOP (owner / manager / staff: staff_members, unchanged)
 *
 * The organization is the existing `merchants` row. An organization id sent
 * by a client is only a *choice* among the caller's own memberships; it is
 * checked here and never grants anything by itself. Organization roles see
 * aggregates and administer shops and staff. They do not see a shop's
 * customers or ledger rows unless they also hold a staff membership in that
 * shop (customer privacy, §10).
 */
export type OrgRole = "org_owner" | "org_admin" | "regional_manager" | "org_finance";

export type OrgPermission =
  | "org.view"
  | "org.reports"
  | "org.manage_shops"
  | "org.manage_regions"
  | "org.manage_staff"
  | "org.view_billing"
  | "org.view_audit"
  | "org.settings";

const MATRIX: Record<OrgRole, ReadonlySet<OrgPermission>> = {
  org_owner: new Set(["org.view", "org.reports", "org.manage_shops", "org.manage_regions", "org.manage_staff", "org.view_billing", "org.view_audit", "org.settings"]),
  org_admin: new Set(["org.view", "org.reports", "org.manage_shops", "org.manage_regions", "org.manage_staff", "org.view_audit", "org.settings"]),
  regional_manager: new Set(["org.view", "org.reports"]),
  org_finance: new Set(["org.view", "org.reports", "org.view_billing"]),
};

export function orgCan(role: OrgRole, p: OrgPermission): boolean {
  return MATRIX[role].has(p);
}

export interface OrgContext {
  actor: Actor;
  merchantId: string;
  name: string;
  status: "pending" | "active" | "restricted" | "suspended" | "deactivated" | "rejected";
  role: OrgRole;
  /** Set for regional_manager only. */
  regionId: string | null;
}

/** The caller's active organization memberships (for menus; authorization still goes through orgContext). */
export async function myOrganizations(db: Executor, actor: Actor) {
  return db
    .select({ merchantId: organizationMembers.merchantId, role: organizationMembers.role, regionId: organizationMembers.regionId, name: merchants.businessName, status: merchants.status })
    .from(organizationMembers)
    .innerJoin(merchants, eq(merchants.id, organizationMembers.merchantId))
    .where(and(eq(organizationMembers.userId, actor.userId), eq(organizationMembers.status, "active")));
}

/**
 * Resolves the organization context. `requested` (from the client) must be
 * one of the caller's memberships; without it, the caller's only membership.
 * Unknown or foreign organization ids answer NOT_FOUND (no existence oracle).
 */
export async function orgContext(db: Executor, actor: Actor, requested?: string | null): Promise<OrgContext> {
  const mine = await myOrganizations(db, actor);
  const m = requested ? mine.find((x) => x.merchantId === requested) : mine.length === 1 ? mine[0] : undefined;
  if (!m) {
    if (requested) {
      await deny(db, actor, "org.view", { entityType: "organization", entityId: requested, reason: "not_member" });
      throw new AppError("NOT_FOUND");
    }
    throw new AppError(mine.length ? "VALIDATION" : "FORBIDDEN", mine.length ? { fields: { organization: "required" } } : { reason: "no_organization" });
  }
  // Archived or rejected organizations: no organization console at all. Suspended: read-only (see requireOrgPermission).
  if (m.status === "deactivated" || m.status === "rejected") throw new AppError("FORBIDDEN", { reason: "organization_inactive" });
  return { actor, merchantId: m.merchantId, name: m.name, status: m.status, role: m.role, regionId: m.regionId };
}

async function deny(db: Executor, actor: Actor, permission: string, e: { entityType: string; entityId?: string | null; reason: string; merchantId?: string }) {
  await writeAudit(db, {
    shopId: null,
    actorUserId: actor.userId,
    action: "org.denied",
    entityType: e.entityType,
    entityId: e.entityId ?? null,
    requestId: actor.requestId,
    metadata: { permission, reason: e.reason, ...(e.merchantId ? { merchantId: e.merchantId } : {}) },
  });
}

const WRITES: ReadonlySet<OrgPermission> = new Set(["org.manage_shops", "org.manage_regions", "org.manage_staff", "org.settings"]);

/** Role check (audited on refusal). A suspended organization keeps read access; every change is refused. */
export async function requireOrgPermission(db: Executor, ctx: OrgContext, p: OrgPermission) {
  if (!orgCan(ctx.role, p)) {
    await deny(db, ctx.actor, p, { entityType: "organization", entityId: ctx.merchantId, reason: "role", merchantId: ctx.merchantId });
    throw new AppError("FORBIDDEN", { permission: p });
  }
  if (WRITES.has(p) && ctx.status !== "active") throw new AppError("FORBIDDEN", { reason: ctx.status === "restricted" ? "merchant_restricted" : "organization_suspended" });
}

/** Shops inside the caller's scope: the whole organization, or the manager's region. */
export async function scopedShops(db: Executor, ctx: OrgContext) {
  return db
    .select({ id: shops.id, name: shops.name, status: shops.status, regionId: shops.regionId, timezone: shops.timezone, createdAt: shops.createdAt })
    .from(shops)
    .where(and(eq(shops.merchantId, ctx.merchantId), ctx.role === "regional_manager" ? eq(shops.regionId, ctx.regionId!) : undefined))
    .orderBy(shops.createdAt);
}

/** A shop id from the client is accepted only if it is inside the caller's scope; otherwise NOT_FOUND. */
export async function requireShopInScope(db: Executor, ctx: OrgContext, shopId: string) {
  const [s] = await db
    .select({ id: shops.id, regionId: shops.regionId, name: shops.name })
    .from(shops)
    .where(and(eq(shops.id, shopId), eq(shops.merchantId, ctx.merchantId)));
  if (!s || (ctx.role === "regional_manager" && s.regionId !== ctx.regionId)) {
    await deny(db, ctx.actor, "org.shop_scope", { entityType: "shop", entityId: shopId, reason: "out_of_scope", merchantId: ctx.merchantId });
    throw new AppError("NOT_FOUND");
  }
  return s;
}

/** A region id from the client: must belong to the organization (and be the manager's own region). */
export async function requireRegionInScope(db: Executor, ctx: OrgContext, regionId: string) {
  const [r] = await db.select().from(regions).where(and(eq(regions.id, regionId), eq(regions.merchantId, ctx.merchantId)));
  if (!r || (ctx.role === "regional_manager" && r.id !== ctx.regionId)) {
    await deny(db, ctx.actor, "org.region_scope", { entityType: "region", entityId: regionId, reason: "out_of_scope", merchantId: ctx.merchantId });
    throw new AppError("NOT_FOUND");
  }
  return r;
}

export async function shopIdsInScope(db: Executor, ctx: OrgContext, filter?: { shopId?: string; regionId?: string }) {
  if (filter?.shopId) return [(await requireShopInScope(db, ctx, filter.shopId)).id];
  if (filter?.regionId) await requireRegionInScope(db, ctx, filter.regionId);
  const all = await scopedShops(db, ctx);
  return all.filter((s) => !filter?.regionId || s.regionId === filter.regionId).map((s) => s.id);
}
