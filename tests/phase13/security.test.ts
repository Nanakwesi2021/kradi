import { beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import { auditLogs, invitations, organizationMembers, staffMembers } from "@/server/db/schema";
import { GET as dashboardGet } from "@/app/api/org/[orgId]/dashboard/route";
import { GET as reportsGet } from "@/app/api/org/[orgId]/reports/route";
import { GET as exportGet } from "@/app/api/org/[orgId]/reports/export/route";
import { GET as billingGet } from "@/app/api/org/[orgId]/billing/route";
import { GET as auditGet } from "@/app/api/org/[orgId]/audit/route";
import { GET as staffGet } from "@/app/api/org/[orgId]/staff/route";
import { POST as invitePost } from "@/app/api/org/[orgId]/invitations/route";
import { POST as shopsPost } from "@/app/api/org/[orgId]/shops/route";
import { POST as acceptPost } from "@/app/api/invitations/accept/route";
import { GET as myShopsGet } from "@/app/api/me/shops/route";
import { POST as switchPost } from "@/app/api/me/active-shop/route";
import { GET as accountGet } from "@/app/api/accounts/[id]/route";
import { GET as customersGet } from "@/app/api/customers/route";
import { POST as creditPost } from "@/app/api/accounts/[id]/credit/route";
import { POST as qrResolvePost } from "@/app/api/qr/resolve/route";
import { issueCustomerQr } from "@/server/domain/qr";
import { askAssistant } from "@/server/intelligence/ai/assistant";
import { invite, acceptInvitation } from "@/server/org/members";
import { postCredit } from "@/server/domain/ledger";
import { actorFor, call, customerIn, freshDb, nextPhone, op, sessionCookieFor } from "../helpers";
import { flag } from "../phase12/world";
import { orgMember, orgWorld, shopStaff } from "./world";

let db: Db;
beforeEach(async () => {
  db = await freshDb();
});
type H = Parameters<typeof call>[0];
const h = (x: unknown) => x as H;
const credit = (amountMinor: number) => ({ amountMinor, operationId: op(), overrideLimit: false, notify: false });

describe("organization scope: role × scope, IDOR, escalation (§12–§14, §21, §69)", () => {
  it("organization A cannot read organization B, by id in the URL: NOT_FOUND + audited", async () => {
    const w = await orgWorld(db);
    const foreign = w.other.ctx.shop.merchantId;
    for (const handler of [dashboardGet, reportsGet, billingGet, auditGet, staffGet]) {
      const r = await call(h(handler), { method: "GET", cookie: w.ownerCookie, params: { orgId: foreign } });
      expect([r.status, r.json.error?.code]).toEqual([404, "NOT_FOUND"]);
    }
    const r = await call(h(shopsPost), { cookie: w.ownerCookie, params: { orgId: foreign }, body: { name: "Injected", ownerDisplayName: "X" } });
    expect(r.status).toBe(404);
    const denied = await db.select().from(auditLogs).where(eq(auditLogs.action, "org.denied"));
    expect(denied.length).toBeGreaterThanOrEqual(6);
    expect(denied[0]!.metadata).toMatchObject({ reason: "not_member" });
    // Repeated probing raises a security alert for review (Phase 12 anomaly engine).
    const { runAnomalyDetection } = await import("@/server/intelligence/anomalies");
    expect((await runAnomalyDetection(db)).detectors.cross_scope_attempts).toBe(1);
  });

  it("report filters cannot reach another organization's shop or region (shop/region IDOR)", async () => {
    const w = await orgWorld(db);
    const r = await call(h(reportsGet), { method: "GET", cookie: w.ownerCookie, params: { orgId: w.org.merchantId }, path: `/api/x?shopId=${w.other.ctx.shop.id}` });
    expect(r.status).toBe(404);
    const ok = await call(h(reportsGet), { method: "GET", cookie: w.ownerCookie, params: { orgId: w.org.merchantId }, path: `/api/x?shopId=${w.shopB}` });
    expect((ok.json.data as { shops: { shopId: string }[] }).shops.map((s) => s.shopId)).toEqual([w.shopB]);
  });

  it("regional manager sees only the assigned region; other region and its shops are NOT_FOUND", async () => {
    const w = await orgWorld(db);
    const rm = await orgMember(db, w, "regional_manager", w.north.id);
    const all = await call(h(reportsGet), { method: "GET", cookie: rm.cookie, params: { orgId: w.org.merchantId } });
    expect((all.json.data as { shops: { shopId: string }[] }).shops.map((s) => s.shopId)).toEqual([w.shopA]);
    expect((await call(h(reportsGet), { method: "GET", cookie: rm.cookie, params: { orgId: w.org.merchantId }, path: `/api/x?regionId=${w.south.id}` })).status).toBe(404);
    expect((await call(h(reportsGet), { method: "GET", cookie: rm.cookie, params: { orgId: w.org.merchantId }, path: `/api/x?shopId=${w.shopB}` })).status).toBe(404);
    // No billing, no staff management, no shop creation, no audit.
    for (const [handler, method] of [[billingGet, "GET"], [auditGet, "GET"]] as const) expect((await call(h(handler), { method, cookie: rm.cookie, params: { orgId: w.org.merchantId } })).status).toBe(403);
    expect((await call(h(shopsPost), { cookie: rm.cookie, params: { orgId: w.org.merchantId }, body: { name: "X shop", ownerDisplayName: "X" } })).status).toBe(403);
    const staff = (await call(h(staffGet), { method: "GET", cookie: rm.cookie, params: { orgId: w.org.merchantId } })).json.data as { shops: { id: string }[]; members: unknown[] };
    expect(staff.shops.map((s) => s.id)).toEqual([w.shopA]);
    expect(staff.members).toEqual([]);
  });

  it("a shop manager (no organization role) cannot open organization reports or billing (§83 scenario 7)", async () => {
    const w = await orgWorld(db);
    const mgr = await shopStaff(db, w, w.shopA, "manager");
    for (const handler of [dashboardGet, billingGet, reportsGet]) {
      const r = await call(h(handler), { method: "GET", cookie: mgr.cookie, params: { orgId: w.org.merchantId } });
      expect(r.status).toBe(404); // not a member: same answer as a foreign organization
    }
  });

  it("billing: owner and finance only; admin and regional manager refused", async () => {
    const w = await orgWorld(db);
    const fin = await orgMember(db, w, "org_finance");
    const adm = await orgMember(db, w, "org_admin");
    expect((await call(h(billingGet), { method: "GET", cookie: fin.cookie, params: { orgId: w.org.merchantId } })).status).toBe(200);
    expect((await call(h(billingGet), { method: "GET", cookie: w.ownerCookie, params: { orgId: w.org.merchantId } })).status).toBe(200);
    expect((await call(h(billingGet), { method: "GET", cookie: adm.cookie, params: { orgId: w.org.merchantId } })).status).toBe(403);
    // Finance cannot change anything.
    expect((await call(h(shopsPost), { cookie: fin.cookie, params: { orgId: w.org.merchantId }, body: { name: "Fin shop", ownerDisplayName: "F" } })).status).toBe(403);
  });

  it("role escalation: invitees cannot choose their role; admins cannot appoint admins; only the invited phone can accept", async () => {
    const w = await orgWorld(db);
    const adm = await orgMember(db, w, "org_admin");
    const r = await call(h(invitePost), { cookie: adm.cookie, params: { orgId: w.org.merchantId }, body: { kind: "org_member", phone: nextPhone(), name: "Second admin", role: "org_admin" } });
    expect([r.status, r.json.error?.details?.reason]).toEqual([403, "owner_only"]);
    const bad = await call(h(invitePost), { cookie: w.ownerCookie, params: { orgId: w.org.merchantId }, body: { kind: "org_member", phone: nextPhone(), name: "Owner2", role: "org_owner" } });
    expect(bad.status).toBe(422);
    const phone = nextPhone();
    const inv = await invite(db, w.org, { kind: "shop_staff", phone, name: "Karim", role: "staff", shopId: w.shopA });
    // Someone else holding the link: refused.
    const stranger = await actorFor(db, nextPhone());
    const s = await call(h(acceptPost), { cookie: await sessionCookieFor(db, stranger.userId), body: { token: inv.token } });
    expect(s.status).toBe(404);
    // Extra fields (a chosen role) are refused by the schema.
    const invitee = await actorFor(db, phone);
    const cookie = await sessionCookieFor(db, invitee.userId);
    expect((await call(h(acceptPost), { cookie, body: { token: inv.token, role: "owner" } })).status).toBe(422);
    const ok = await call(h(acceptPost), { cookie, body: { token: inv.token } });
    expect(ok.json.data).toMatchObject({ role: "staff", shopId: w.shopA });
    const [m] = await db.select().from(staffMembers).where(and(eq(staffMembers.userId, invitee.userId), eq(staffMembers.shopId, w.shopA)));
    expect(m!.role).toBe("staff");
    // Single use.
    expect((await call(h(acceptPost), { cookie, body: { token: inv.token } })).status).toBe(404);
    const [stored] = await db.select().from(invitations).where(eq(invitations.id, inv.id));
    expect(stored!.tokenHash).not.toContain(inv.token);
    // Expired invitations cannot be accepted.
    const p2 = nextPhone();
    const inv2 = await invite(db, w.org, { kind: "shop_staff", phone: p2, name: "Late", role: "staff", shopId: w.shopB });
    await db.update(invitations).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(invitations.id, inv2.id));
    await expect(acceptInvitation(db, await actorFor(db, p2), inv2.token)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("shop context and customer privacy across shops (§10, §19–§21, §34, §72)", () => {
  it("switcher lists only own shops; switching to a foreign shop is NOT_FOUND; the server decides the shop", async () => {
    const w = await orgWorld(db);
    const list = (await call(h(myShopsGet), { method: "GET", cookie: w.ownerCookie })).json.data as { shops: { shopId: string }[] };
    expect(list.shops.map((s) => s.shopId).sort()).toEqual([w.shopA, w.shopB].sort());
    expect((await call(h(switchPost), { cookie: w.ownerCookie, body: { shopId: w.other.ctx.shop.id } })).status).toBe(404);
    // A staff member of shop A only cannot switch into shop B.
    const st = await shopStaff(db, w, w.shopA);
    expect((await call(h(switchPost), { cookie: st.cookie, body: { shopId: w.shopB } })).status).toBe(404);
  });

  it("a customer of shop A is invisible from shop B (account, search, credit, QR, assistant)", async () => {
    const w = await orgWorld(db);
    const phone = nextPhone();
    const inA = await customerIn(db, w.ctxA, { name: "Latifa Secret", phone });
    await postCredit(db, w.ctxA, inA.id, credit(12_300));
    // Owner works in shop B now (session's active shop).
    expect((await call(h(switchPost), { cookie: w.ownerCookie, body: { shopId: w.shopB } })).status).toBe(200);
    expect((await call(h(accountGet), { method: "GET", cookie: w.ownerCookie, params: { id: inA.id } })).status).toBe(404);
    const search = await call(h(customersGet), { method: "GET", cookie: w.ownerCookie, path: "/api/customers?q=Latifa" });
    expect((search.json.data as { items: unknown[] }).items).toEqual([]);
    const posted = await call(h(creditPost), { cookie: w.ownerCookie, params: { id: inA.id }, body: credit(100) });
    expect(posted.status).toBe(404);
    // The customer's QR for shop A cannot be resolved by shop B.
    const customer = await actorFor(db, phone);
    const qr = await issueCustomerQr(db, customer, inA.id);
    const res = await call(h(qrResolvePost), { cookie: w.ownerCookie, body: { token: qr.payload } });
    expect(res.json.error?.code).toBe("QR_INVALID");
    // Positive control: the same, still-valid QR resolves in its own shop.
    expect((await call(h(switchPost), { cookie: w.ownerCookie, body: { shopId: w.shopA } })).status).toBe(200);
    const own = await call(h(qrResolvePost), { cookie: w.ownerCookie, body: { token: qr.payload } });
    expect((own.json.data as { id: string }).id).toBe(inA.id);
    expect((await call(h(switchPost), { cookie: w.ownerCookie, body: { shopId: w.shopB } })).status).toBe(200);
    // AI assistant in shop B cannot reach shop A's customer or figures.
    await flag(db, "merchant_assistant", true, w.shopB);
    const ai = await askAssistant(db, w.ctxB, "Record a 10 MAD payment from Latifa");
    expect(ai.answer?.key).toBe("assistant.a.no_customer");
    const totals = await askAssistant(db, w.ctxB, `Which customers owe me? shop ${w.shopA}`);
    expect(totals.items).toEqual([]);
    // Same person may be a customer of B, as a separate account with its own balance (no automatic merge).
    const inB = await customerIn(db, w.ctxB, { name: "Latifa", phone });
    expect(inB.id).not.toBe(inA.id);
    expect(inB.balanceMinor).toBe(0);
  });

  it("organization roles see aggregates, never a shop's customer list or ledger rows", async () => {
    const w = await orgWorld(db);
    const c = await customerIn(db, w.ctxA, { name: "Hidden Customer" });
    await postCredit(db, w.ctxA, c.id, credit(5_000));
    const fin = await orgMember(db, w, "org_finance");
    const d = await call(h(dashboardGet), { method: "GET", cookie: fin.cookie, params: { orgId: w.org.merchantId } });
    expect(JSON.stringify(d.json)).not.toMatch(/Hidden Customer|\+2126/);
    // No shop membership → no merchant API at all.
    expect((await call(h(accountGet), { method: "GET", cookie: fin.cookie, params: { id: c.id } })).json.error?.code).toBe("SHOP_REQUIRED");
    const csv = await (await exportGet(new Request(`https://kredi.test/api/org/${w.org.merchantId}/reports/export`, { headers: { cookie: fin.cookie } }), { params: Promise.resolve({ orgId: w.org.merchantId }) })).text();
    expect(csv).not.toMatch(/Hidden Customer|\+2126/);
    expect(csv).toMatch(/Atlas A/);
    expect(csv).toMatch(/TOTAL,,1,50\.00/);
  });

  it("export: other organization refused, audited, rate-limited", async () => {
    const w = await orgWorld(db);
    const foreign = await exportGet(new Request(`https://kredi.test/x`, { headers: { cookie: w.ownerCookie } }), { params: Promise.resolve({ orgId: w.other.ctx.shop.merchantId }) });
    expect(foreign.status).toBe(404);
    for (let i = 0; i < 10; i++) expect((await exportGet(new Request(`https://kredi.test/x`, { headers: { cookie: w.ownerCookie } }), { params: Promise.resolve({ orgId: w.org.merchantId }) })).status).toBe(200);
    expect((await exportGet(new Request(`https://kredi.test/x`, { headers: { cookie: w.ownerCookie } }), { params: Promise.resolve({ orgId: w.org.merchantId }) })).status).toBe(429);
    expect((await db.select().from(auditLogs).where(eq(auditLogs.action, "org.report_exported"))).length).toBe(10);
  });

  it("existing single-shop merchants: org owner exists, no enterprise surface needed, everything unchanged", async () => {
    const w = await orgWorld(db);
    const [m] = await db.select().from(organizationMembers).where(eq(organizationMembers.merchantId, w.other.ctx.shop.merchantId));
    expect(m).toMatchObject({ role: "org_owner", userId: w.other.owner.userId, status: "active" });
    const cookie = await sessionCookieFor(db, w.other.owner.userId);
    const shops = (await call(h(myShopsGet), { method: "GET", cookie })).json.data as { shops: unknown[] };
    expect(shops.shops).toHaveLength(1);
    const c = await customerIn(db, w.other.ctx);
    expect((await call(h(creditPost), { cookie, params: { id: c.id }, body: credit(1_000) })).status).toBe(200);
  });
});
