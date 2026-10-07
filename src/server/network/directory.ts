import "server-only";
import { and, eq, ilike, or, sql } from "drizzle-orm";
import type { Db, Executor } from "../db/client";
import { merchants, networkMemberships, shopPublicProfiles, shops } from "../db/schema";
import { AppError, isUniqueViolation } from "../errors";
import type { Actor, MerchantContext } from "../auth/context";
import { requirePermission } from "../auth/context";
import { authorizeAdmin } from "../admin/core";
import { isEnabled } from "../admin/flags";
import { consume } from "../resilience/rate-limit";
import { writeAudit } from "../domain/audit";
import { SHOP_CATEGORIES, SHOP_SERVICES } from "./model";

/**
 * Network membership and the merchant directory (Phase 19 §7, §17, §19, §54–§56).
 *
 * A shop is in the network only if its owner joins (membership `active`).
 * A public profile is a separate, explicit choice, and only the fields of
 * `shop_public_profiles` can ever be public: business name, category, city
 * and area (never coordinates), services, languages, opening hours. Never
 * revenue, customer counts, credit exposure, health or risk.
 * Search returns at most 20 rows, no total, no pagination past 100 results,
 * and is rate-limited per caller: the directory cannot be scraped quickly.
 */
export const DIRECTORY_LIMITS = { perCallerPerMinute: 30, pageSize: 20, maxOffset: 80 } as const;

export async function setMembership(db: Db, ctx: MerchantContext, status: "active" | "revoked", reason?: string) {
  await requirePermission(db, ctx, "shop.settings");
  const now = new Date();
  const [row] = await db
    .insert(networkMemberships)
    .values({ shopId: ctx.shop.id, merchantId: ctx.shop.merchantId, status, scope: ["connections", "directory"], activatedAt: status === "active" ? now : null, revokedAt: status === "revoked" ? now : null, reason: reason ?? null, updatedBy: ctx.userId })
    .onConflictDoUpdate({
      target: networkMemberships.shopId,
      // A suspension by KREDI cannot be undone by the merchant.
      set: { status: sql`case when ${networkMemberships.status} = 'suspended' then 'suspended' else ${status} end`, activatedAt: status === "active" ? now : sql`${networkMemberships.activatedAt}`, revokedAt: status === "revoked" ? now : null, reason: reason ?? null, updatedBy: ctx.userId, updatedAt: now },
    })
    .returning();
  if (status === "revoked") await db.update(shopPublicProfiles).set({ isPublic: false, indexable: false, updatedAt: now }).where(eq(shopPublicProfiles.shopId, ctx.shop.id));
  await writeAudit(db, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "network.membership_changed", entityType: "shop", entityId: ctx.shop.id, requestId: ctx.requestId, metadata: { status: row!.status, reason: reason ?? null } });
  return { status: row!.status };
}

/** Platform admin: suspend or restore a shop's network membership (network.manage, audited). */
export async function adminSetMembership(db: Db, actor: Actor, shopId: string, status: "active" | "suspended", reason: string) {
  await authorizeAdmin(db, actor, "network.manage", { entityType: "shop", entityId: shopId, shopId });
  if (!reason || reason.trim().length < 5) throw new AppError("VALIDATION", { fields: { reason: "required" } });
  const [row] = await db.update(networkMemberships).set({ status, reason, updatedBy: actor.userId, updatedAt: new Date() }).where(eq(networkMemberships.shopId, shopId)).returning();
  if (!row) throw new AppError("NOT_FOUND");
  if (status === "suspended") await db.update(shopPublicProfiles).set({ isPublic: false, indexable: false }).where(eq(shopPublicProfiles.shopId, shopId));
  await writeAudit(db, { shopId, actorUserId: actor.userId, action: "network.membership_changed", entityType: "shop", entityId: shopId, requestId: actor.requestId, metadata: { status, reason, by: "admin" } });
  return { status };
}

export interface ProfileInput {
  slug: string;
  displayName: string;
  category: (typeof SHOP_CATEGORIES)[number];
  city: string;
  area?: string | null;
  services: (typeof SHOP_SERVICES)[number][];
  languages: ("fr" | "ar" | "en")[];
  openingHours?: string | null;
  isPublic: boolean;
  indexable: boolean;
}

export async function upsertProfile(db: Db, ctx: MerchantContext, p: ProfileInput) {
  await requirePermission(db, ctx, "shop.settings");
  const [m] = await db.select({ status: networkMemberships.status }).from(networkMemberships).where(eq(networkMemberships.shopId, ctx.shop.id)).limit(1);
  if (p.isPublic && m?.status !== "active") throw new AppError("FORBIDDEN", { reason: "network_membership_required" });
  if (ctx.shop.isSandbox && p.isPublic) throw new AppError("FORBIDDEN", { reason: "sandbox_shop" });
  const values = { displayName: p.displayName.trim(), category: p.category, city: p.city.trim(), area: p.area?.trim() || null, services: [...new Set(p.services)], languages: [...new Set(p.languages)], openingHours: p.openingHours?.trim() || null, isPublic: p.isPublic, indexable: p.isPublic && p.indexable, updatedBy: ctx.userId, updatedAt: new Date() };
  try {
    await db.insert(shopPublicProfiles).values({ shopId: ctx.shop.id, slug: p.slug, ...values }).onConflictDoUpdate({ target: shopPublicProfiles.shopId, set: { slug: p.slug, ...values } });
  } catch (e) {
    if (isUniqueViolation(e)) throw new AppError("VALIDATION", { fields: { slug: "taken" } });
    throw e;
  }
  await writeAudit(db, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "network.profile_updated", entityType: "shop", entityId: ctx.shop.id, requestId: ctx.requestId, metadata: { isPublic: values.isPublic, indexable: values.indexable, slug: p.slug } });
  return { slug: p.slug, isPublic: values.isPublic, indexable: values.indexable };
}

export async function myProfile(db: Executor, ctx: MerchantContext) {
  const [row] = await db.select().from(shopPublicProfiles).where(eq(shopPublicProfiles.shopId, ctx.shop.id)).limit(1);
  const [m] = await db.select().from(networkMemberships).where(eq(networkMemberships.shopId, ctx.shop.id)).limit(1);
  return { membership: m ? { status: m.status, activatedAt: m.activatedAt } : { status: "none" as const, activatedAt: null }, profile: row ?? null };
}

/** The public projection: the ONLY shape that ever leaves through the directory. */
const PUBLIC = {
  slug: shopPublicProfiles.slug,
  name: shopPublicProfiles.displayName,
  category: shopPublicProfiles.category,
  city: shopPublicProfiles.city,
  area: shopPublicProfiles.area,
  services: shopPublicProfiles.services,
  languages: shopPublicProfiles.languages,
  openingHours: shopPublicProfiles.openingHours,
  indexable: shopPublicProfiles.indexable,
};
const visible = and(eq(shopPublicProfiles.isPublic, true), eq(networkMemberships.status, "active"), eq(shops.status, "active"), eq(shops.isSandbox, false), eq(merchants.status, "active"));

export async function searchDirectory(db: Db, callerKey: string, q: { text?: string; city?: string; category?: string; offset?: number }) {
  if (!(await isEnabled(db, "network_directory"))) throw new AppError("FORBIDDEN", { reason: "feature_disabled", flag: "network_directory" });
  const r = await consume(db, `dir:${callerKey}`, DIRECTORY_LIMITS.perCallerPerMinute, 60);
  if (!r.allowed) throw new AppError("RATE_LIMITED", { retryAfterSec: r.retryAfterSec });
  const text = q.text?.trim();
  if (text !== undefined && text.length < 2) throw new AppError("VALIDATION", { fields: { q: "min_2" } });
  if (!text && !q.city && !q.category) throw new AppError("VALIDATION", { fields: { q: "required" } });
  const offset = Math.min(Math.max(0, q.offset ?? 0), DIRECTORY_LIMITS.maxOffset);
  const like = text ? `%${text.replace(/[%_\\]/g, "")}%` : null;
  const rows = await db
    .select(PUBLIC)
    .from(shopPublicProfiles)
    .innerJoin(shops, eq(shops.id, shopPublicProfiles.shopId))
    .innerJoin(merchants, eq(merchants.id, shops.merchantId))
    .innerJoin(networkMemberships, eq(networkMemberships.shopId, shops.id))
    .where(and(visible, like ? or(ilike(shopPublicProfiles.displayName, like), ilike(shopPublicProfiles.area, like)) : undefined, q.city ? ilike(shopPublicProfiles.city, q.city.trim()) : undefined, q.category ? eq(shopPublicProfiles.category, q.category) : undefined))
    .orderBy(shopPublicProfiles.displayName, shopPublicProfiles.slug)
    .limit(DIRECTORY_LIMITS.pageSize)
    .offset(offset);
  return { items: rows.map(({ indexable: _i, ...x }) => x), nextOffset: rows.length === DIRECTORY_LIMITS.pageSize && offset + DIRECTORY_LIMITS.pageSize <= DIRECTORY_LIMITS.maxOffset ? offset + DIRECTORY_LIMITS.pageSize : null };
}

/** One public profile, or null (an unknown slug and a private profile look the same). */
export async function publicProfile(db: Executor, slug: string) {
  if (!(await isEnabled(db, "network_directory"))) return null;
  if (!/^[a-z0-9-]{3,48}$/.test(slug)) return null;
  const [row] = await db
    .select(PUBLIC)
    .from(shopPublicProfiles)
    .innerJoin(shops, eq(shops.id, shopPublicProfiles.shopId))
    .innerJoin(merchants, eq(merchants.id, shops.merchantId))
    .innerJoin(networkMemberships, eq(networkMemberships.shopId, shops.id))
    .where(and(visible, eq(shopPublicProfiles.slug, slug)))
    .limit(1);
  return row ?? null;
}
