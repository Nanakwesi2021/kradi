import { beforeEach, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import { auditLogs, merchantSubscriptions, sessions, shops, staffMembers } from "@/server/db/schema";
import { POST as shopsPost } from "@/app/api/org/[orgId]/shops/route";
import { POST as invitePost } from "@/app/api/org/[orgId]/invitations/route";
import { PUT as planPut } from "@/app/api/admin/plans/[id]/route";
import { PUT as subPut } from "@/app/api/admin/merchants/[id]/subscription/route";
import { GET as auditGet } from "@/app/api/org/[orgId]/audit/route";
import { POST as creditPost } from "@/app/api/accounts/[id]/credit/route";
import { DELETE as removeStaffRoute } from "@/app/api/staff/[id]/route";
import { orgContext } from "@/server/org/scope";
import { createShop } from "@/server/org/shops";
import { limitsFor } from "@/server/org/entitlements";
import { postCredit } from "@/server/domain/ledger";
import { call, customerIn, freshDb, merchantWithShop, nextPhone, op, sessionCookieFor } from "../helpers";
import { admin } from "../phase7/world";
import { enterprisePlan, moneyFingerprint, orgWorld, shopStaff } from "./world";

let db: Db;
beforeEach(async () => {
  db = await freshDb();
});
type H = Parameters<typeof call>[0];
const h = (x: unknown) => x as H;
const credit = (amountMinor: number) => ({ amountMinor, operationId: op(), overrideLimit: false, notify: false });

describe("plans, entitlements and organization billing (§26–§30, §74, §83 scenario 2 & 12)", () => {
  it("without a plan a merchant keeps one shop (today's behaviour); with a plan the limit is enforced centrally", async () => {
    const m = await merchantWithShop(db, "Solo", null);
    const cookie = await sessionCookieFor(db, m.owner.userId);
    const orgId = m.ctx.shop.merchantId;
    expect(await limitsFor(db, orgId)).toMatchObject({ planId: null, maxShops: 1, billingStatus: "none" });
    const r = await call(h(shopsPost), { cookie, params: { orgId }, body: { name: "Second", ownerDisplayName: "Samir" } });
    expect([r.status, r.json.error?.details]).toEqual([403, { reason: "plan_limit", limit: "shops", max: 1, used: 1 }]);
    await enterprisePlan(db, orgId, { maxShops: 2 });
    const ok = await call(h(shopsPost), { cookie, params: { orgId }, body: { name: "Second", ownerDisplayName: "Samir", copyRulesFrom: m.ctx.shop.id } });
    expect(ok.status).toBe(200);
    const [second] = await db.select().from(shops).where(eq(shops.id, (ok.json.data as { id: string }).id));
    expect(second).toMatchObject({ merchantId: orgId, overdueAfterDays: 30, currency: "MAD" });
    expect((await call(h(shopsPost), { cookie, params: { orgId }, body: { name: "Third", ownerDisplayName: "Samir" } })).json.error?.details).toMatchObject({ reason: "plan_limit" });
  });

  it("billing failure blocks growth only; shops, customers, balances, credit and audit stay intact (§30)", async () => {
    const w = await orgWorld(db);
    const c = await customerIn(db, w.ctxA);
    await postCredit(db, w.ctxA, c.id, credit(9_000));
    const before = await moneyFingerprint(db);
    await db.update(merchantSubscriptions).set({ status: "past_due" }).where(eq(merchantSubscriptions.merchantId, w.org.merchantId));
    const after = await moneyFingerprint(db);
    expect([after.b, after.l, after.n]).toEqual([before.b, before.l, before.n]);
    await expect(createShop(db, w.org, { name: "Blocked", ownerDisplayName: "X" })).rejects.toMatchObject({ details: { reason: "billing_inactive" } });
    const inv = await call(h(invitePost), { cookie: w.ownerCookie, params: { orgId: w.org.merchantId }, body: { kind: "shop_staff", phone: nextPhone(), name: "New", role: "staff", shopId: w.shopA } });
    expect(inv.json.error?.details).toMatchObject({ reason: "billing_inactive" });
    // Operating continues: a credit can still be recorded.
    await db.execute(sql`update sessions set active_shop_id = ${w.shopA} where user_id = ${w.owner.userId}`);
    expect((await call(h(creditPost), { cookie: w.ownerCookie, params: { id: c.id }, body: credit(1_000) })).status).toBe(200);
    expect((await db.select().from(shops).where(eq(shops.merchantId, w.org.merchantId))).length).toBe(2);
  });

  it("platform billing authority: billing.manage with step-up and reason; support admin refused; ledger untouched", async () => {
    const m = await merchantWithShop(db, "Billing", null);
    const c = await customerIn(db, m.ctx);
    await postCredit(db, m.ctx, c.id, credit(4_000));
    const before = await moneyFingerprint(db);
    const fin = await admin(db, "finance_admin");
    const sup = await admin(db, "support_admin");
    const plan = { name: "Groupe", priceMonthlyMinor: 49_900, maxShops: 5, maxRegions: 2, maxStaffMembers: 20, maxActiveCustomers: 5_000, isActive: true, reason: "Pilot plan for merchant groups" };
    expect((await call(h(planPut), { method: "PUT", cookie: sup.cookie, params: { id: "groupe" }, body: plan })).status).toBe(403);
    const noStep = await admin(db, "finance_admin", false);
    expect((await call(h(planPut), { method: "PUT", cookie: noStep.cookie, params: { id: "groupe" }, body: plan })).json.error?.code).toBe("REAUTH_REQUIRED");
    expect((await call(h(planPut), { method: "PUT", cookie: fin.cookie, params: { id: "groupe" }, body: plan })).status).toBe(200);
    const s = await call(h(subPut), { method: "PUT", cookie: fin.cookie, params: { id: m.ctx.shop.merchantId }, body: { planId: "groupe", status: "active", reason: "Signed pilot agreement" } });
    expect(s.status).toBe(200);
    expect(await limitsFor(db, m.ctx.shop.merchantId)).toMatchObject({ planId: "groupe", maxShops: 5, billingStatus: "active" });
    await call(h(subPut), { method: "PUT", cookie: fin.cookie, params: { id: m.ctx.shop.merchantId }, body: { planId: "groupe", status: "past_due", reason: "Invoice unpaid (test)" } });
    const after = await moneyFingerprint(db);
    expect([after.b, after.l, after.n]).toEqual([before.b, before.l, before.n]);
    const audits = (await db.select().from(auditLogs).where(eq(auditLogs.action, "admin.subscription_changed"))).map((a) => a.metadata);
    expect(audits[1]).toMatchObject({ from: { status: "active" }, to: { status: "past_due" }, reason: "Invoice unpaid (test)" });
  });
});

describe("staff lifecycle and organization audit (§15–§18, §40–§41, §83 scenarios 8–9)", () => {
  it("shop owner removing staff (existing flow) now also revokes that shop's devices and active shop", async () => {
    const w = await orgWorld(db);
    const st = await shopStaff(db, w, w.shopA);
    await db.execute(sql`insert into sync_devices (device_id, shop_id, user_id, protocol_version) values ('deviceRM0001', ${w.shopA}, ${st.actor.userId}, 2)`);
    await db.update(sessions).set({ activeShopId: w.shopA }).where(eq(sessions.userId, st.actor.userId));
    const [m] = await db.select().from(staffMembers).where(and(eq(staffMembers.userId, st.actor.userId), eq(staffMembers.shopId, w.shopA)));
    await db.execute(sql`update sessions set active_shop_id = ${w.shopA} where user_id = ${w.owner.userId}`);
    const r = await call(h(removeStaffRoute), { method: "DELETE", cookie: w.ownerCookie, params: { id: m!.id } });
    expect(r.status).toBe(200);
    const dev = (await db.execute(sql`select status from sync_devices where device_id = 'deviceRM0001'`)) as unknown as { rows: { status: string }[] };
    expect(dev.rows[0]!.status).toBe("revoked");
    const [sess] = await db.select().from(sessions).where(eq(sessions.userId, st.actor.userId));
    expect(sess!.activeShopId).toBeNull();
    // Their next request has no shop.
    expect((await call(h(creditPost), { cookie: st.cookie, params: { id: m!.id }, body: credit(1) })).json.error?.code).toBe("SHOP_REQUIRED");
  });

  it("organization audit view: staff/shop/role events in scope, no sign-in or security internals, no other organization", async () => {
    const w = await orgWorld(db);
    await shopStaff(db, w, w.shopB);
    await db.execute(sql`insert into audit_logs (shop_id, actor_user_id, action, entity_type, metadata) values (${w.shopA}, ${w.owner.userId}, 'auth.login_failed', 'session', '{"phone":"+212600000000"}'::jsonb)`);
    await db.execute(sql`insert into audit_logs (shop_id, actor_user_id, action, entity_type) values (${w.other.ctx.shop.id}, ${w.other.owner.userId}, 'staff.added', 'staff_member')`);
    const r = await call(h(auditGet), { method: "GET", cookie: w.ownerCookie, params: { orgId: w.org.merchantId } });
    const items = (r.json.data as { items: { action: string; shopId: string | null; detail: Record<string, unknown> }[] }).items;
    const actions = items.map((i) => i.action);
    expect(actions).toEqual(expect.arrayContaining(["org.shop_created", "org.region_created", "org.invitation_created", "org.invitation_accepted"]));
    expect(actions).not.toContain("auth.login_failed");
    expect(items.every((i) => i.shopId === null || [w.shopA, w.shopB].includes(i.shopId))).toBe(true);
    expect(JSON.stringify(items)).not.toMatch(/\+2126|token/);
    // A different organization's owner sees none of it.
    const otherCookie = await sessionCookieFor(db, w.other.owner.userId);
    expect((await call(h(auditGet), { method: "GET", cookie: otherCookie, params: { orgId: w.org.merchantId } })).status).toBe(404);
    const ownOrg = await orgContext(db, w.other.owner);
    expect(ownOrg.merchantId).toBe(w.other.ctx.shop.merchantId);
  });
});
