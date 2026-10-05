import { sql } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import { merchantSubscriptions, subscriptionPlans } from "@/server/db/schema";
import { loadMerchantContext, type Actor, type MerchantContext } from "@/server/auth/context";
import { orgContext } from "@/server/org/scope";
import { createRegion, createShop } from "@/server/org/shops";
import { acceptInvitation, invite } from "@/server/org/members";
import { actorFor, merchantWithShop, nextPhone, sessionCookieFor } from "../helpers";

/** A plan allowing several shops and regions, assigned directly (the admin path has its own test). */
export async function enterprisePlan(db: Db, merchantId: string, opts: { maxShops?: number; maxRegions?: number; maxStaff?: number; status?: "active" | "past_due" } = {}) {
  await db
    .insert(subscriptionPlans)
    .values({ id: "org-test", name: "Organization (test)", priceMonthlyMinor: 0, maxShops: opts.maxShops ?? 10, maxRegions: opts.maxRegions ?? 5, maxStaffMembers: opts.maxStaff ?? 50 })
    .onConflictDoNothing();
  await db.insert(merchantSubscriptions).values({ merchantId, planId: "org-test", status: opts.status ?? "active" });
}

/** The merchant owner's context with a given active shop (as the session would carry it). */
export async function asShop(db: Db, actor: Actor, shopId: string): Promise<MerchantContext> {
  await db.execute(sql`update sessions set active_shop_id = ${shopId} where user_id = ${actor.userId}`);
  return (await loadMerchantContext(db, { ...actor, activeShopId: shopId }))!;
}

/**
 * Organization "Atlas" with shops A (North) and B (South), and organization
 * "Rif" (another tenant) with one shop. Only invented test data.
 */
export async function orgWorld(db: Db) {
  const a = await merchantWithShop(db, "Atlas A", null);
  await enterprisePlan(db, a.ctx.shop.merchantId);
  const org = await orgContext(db, a.owner, a.ctx.shop.merchantId);
  const north = await createRegion(db, org, "North");
  const south = await createRegion(db, org, "South");
  await db.execute(sql`update shops set region_id = ${north.id} where id = ${a.ctx.shop.id}`);
  const shopB = await createShop(db, org, { name: "Atlas B", ownerDisplayName: "Ahmed", regionId: south.id, copyRulesFrom: a.ctx.shop.id });
  const ctxA = await asShop(db, a.owner, a.ctx.shop.id);
  const ctxB = await asShop(db, a.owner, shopB.id);
  const other = await merchantWithShop(db, "Rif Shop", null);
  const ownerCookie = await sessionCookieFor(db, a.owner.userId);
  return { owner: a.owner, ownerCookie, org, north, south, shopA: a.ctx.shop.id, shopB: shopB.id, ctxA, ctxB, other };
}

/** Invites and accepts an organization member; returns their actor and a session cookie. */
export async function orgMember(db: Db, w: Awaited<ReturnType<typeof orgWorld>>, role: "org_admin" | "regional_manager" | "org_finance", regionId?: string) {
  const phone = nextPhone();
  const inv = await invite(db, w.org, { kind: "org_member", phone, name: role, role, ...(regionId ? { regionId } : {}) });
  const actor = await actorFor(db, phone);
  await acceptInvitation(db, actor, inv.token);
  return { actor, cookie: await sessionCookieFor(db, actor.userId) };
}

/** Invites and accepts a shop staff member. */
export async function shopStaff(db: Db, w: Awaited<ReturnType<typeof orgWorld>>, shopId: string, role: "manager" | "staff" = "staff") {
  const phone = nextPhone();
  const inv = await invite(db, w.org, { kind: "shop_staff", phone, name: `Staff ${role}`, role, shopId });
  const actor = await actorFor(db, phone);
  await acceptInvitation(db, actor, inv.token);
  return { actor, cookie: await sessionCookieFor(db, actor.userId), ctx: (await loadMerchantContext(db, actor))! };
}

export async function moneyFingerprint(db: Db) {
  const r = (await db.execute(
    sql`select (select coalesce(sum(balance_minor),0) from customer_accounts)::text b, (select coalesce(sum(effect_minor),0) from ledger_transactions)::text l, (select count(*) from ledger_transactions)::int n, (select count(*) from audit_logs)::int a`,
  )) as unknown as { rows: { b: string; l: string; n: number; a: number }[] };
  return r.rows[0]!;
}
