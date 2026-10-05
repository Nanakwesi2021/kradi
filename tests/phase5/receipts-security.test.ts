import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import { auditLogs, receiptLinks } from "@/server/db/schema";
import { POST as linkRoute } from "@/app/api/transactions/[id]/receipt-link/route";
import { DELETE as revokeRoute } from "@/app/api/receipt-links/[id]/route";
import { GET as receiptRoute } from "@/app/api/transactions/[id]/receipt/route";
import { GET as accountGet } from "@/app/api/accounts/[id]/route";
import { GET as adminMetrics } from "@/app/api/admin/metrics/route";
import { GET as adminPayments } from "@/app/api/admin/payments/route";
import { GET as adminNotifications } from "@/app/api/admin/notifications/route";
import { POST as adminReconcile } from "@/app/api/admin/payments/reconcile/route";
import { POST as pushRegister } from "@/app/api/me/push-devices/route";
import { DELETE as pushRevoke } from "@/app/api/me/push-devices/[id]/route";
import { POST as localeRoute } from "@/app/api/locale/route";
import { postCredit } from "@/server/domain/ledger";
import { buildReceipt, openReceiptLink, receiptText } from "@/server/domain/receipts";
import { actorFor, call, customerIn, freshDb, merchantWithShop, nextPhone, op, sessionCookieFor, grantAdmin } from "../helpers";

let db: Db;
beforeEach(async () => {
  db = await freshDb();
});

async function world() {
  const shop = await merchantWithShop(db, "Al Amal");
  const c = await customerIn(db, shop.ctx, { name: "Youssef" });
  const t = await postCredit(db, shop.ctx, c.id, { amountMinor: 15_000, operationId: op(), overrideLimit: false, notify: false });
  return { shop, c, t, cookie: await sessionCookieFor(db, shop.ctx.userId) };
}

describe("receipts (§40–41)", () => {
  it("one receipt from the ledger, in English, French and Arabic, always with the ledger reference", async () => {
    const w = await world();
    const r = await buildReceipt(db, w.shop.ctx.shop.id, w.t.transaction.id);
    const text = { en: receiptText(r, "en", "Africa/Casablanca"), fr: receiptText(r, "fr", "Africa/Casablanca"), ar: receiptText(r, "ar", "Africa/Casablanca") };
    expect(text.en).toContain("KREDI receipt");
    expect(text.en).toContain("+150.00 MAD");
    expect(text.fr).toContain("Reçu KREDI");
    expect(text.fr).toContain("+150,00 MAD");
    expect(text.ar).toContain("وصل KREDI");
    expect(text.ar).toContain("150,00 درهم");
    for (const s of Object.values(text)) expect(s).toContain(w.t.transaction.reference);
    // The same transaction, three languages, one reference and one amount.
    expect(new Set(Object.values(text).map((s) => s.match(/[KPCA]-[2-9A-HJ-NP-Z]{8}/)![0])).size).toBe(1);
  });
});

describe("shareable receipt links (§42)", () => {
  it("non-guessable, stored hashed, expiring, revocable, counted and audited", async () => {
    const w = await world();
    const r = await call(linkRoute, { cookie: w.cookie, params: { id: w.t.transaction.id }, body: {} });
    expect(r.status).toBe(200);
    const { id, path } = r.json.data as { id: string; path: string };
    const token = path.replace("/r/", "");
    expect(token.length).toBeGreaterThanOrEqual(40);
    expect(path).not.toContain(w.t.transaction.id);
    const [row] = await db.select().from(receiptLinks).where(eq(receiptLinks.id, id));
    expect(JSON.stringify(row)).not.toContain(token);
    const opened = await openReceiptLink(db, token);
    expect(opened?.receipt.transaction.reference).toBe(w.t.transaction.reference);
    expect(JSON.stringify(opened)).not.toMatch(/\+2126/); // no phone number
    expect((await db.select().from(receiptLinks).where(eq(receiptLinks.id, id)))[0]!.accessCount).toBe(1);
    expect(await openReceiptLink(db, `${token.slice(0, -1)}x`)).toBeNull();
    // Revoke (other shop cannot), then the link is dead.
    const other = await merchantWithShop(db, "Other");
    expect((await call(revokeRoute, { method: "DELETE", cookie: await sessionCookieFor(db, other.ctx.userId), params: { id } })).status).toBe(404);
    expect((await call(revokeRoute, { method: "DELETE", cookie: w.cookie, params: { id } })).status).toBe(200);
    expect(await openReceiptLink(db, token)).toBeNull();
    const audit = (await db.select().from(auditLogs)).map((a) => a.action);
    expect(audit).toEqual(expect.arrayContaining(["receipt.link_created", "receipt.link_accessed", "receipt.link_revoked"]));
  });

  it("expired links are dead; another shop cannot create a link to this receipt", async () => {
    const w = await world();
    const r = await call(linkRoute, { cookie: w.cookie, params: { id: w.t.transaction.id }, body: {} });
    const { id, path } = r.json.data as { id: string; path: string };
    await db.update(receiptLinks).set({ expiresAt: new Date(Date.now() - 1) }).where(eq(receiptLinks.id, id));
    expect(await openReceiptLink(db, path.replace("/r/", ""))).toBeNull();
    const other = await merchantWithShop(db, "Other");
    const x = await call(linkRoute, { cookie: await sessionCookieFor(db, other.ctx.userId), params: { id: w.t.transaction.id }, body: {} });
    expect(x.status).toBe(404);
  });
});

describe("admin tooling is admin-only (§46)", () => {
  it("merchants and customers are refused; an admin sees metrics, masked phones, and alerts", async () => {
    const w = await world();
    for (const handler of [adminMetrics, adminPayments, adminNotifications]) {
      expect((await call(handler, { method: "GET", cookie: w.cookie })).status).toBe(403);
    }
    expect((await call(adminReconcile, { cookie: w.cookie, body: {} })).status).toBe(403);
    const admin = await actorFor(db);
    await grantAdmin(db, admin.userId);
    const cookie = await sessionCookieFor(db, admin.userId);
    const m = await call(adminMetrics, { method: "GET", cookie });
    expect(m.status).toBe(200);
    const data = m.json.data as { metrics: { payments: unknown; notifications: unknown; translations: { missingKeys: number } }; alerts: unknown[] };
    expect(data.metrics.payments).toBeTruthy();
    expect(Array.isArray(data.alerts)).toBe(true);
    const n = await call(adminNotifications, { method: "GET", cookie });
    expect(JSON.stringify(n.json)).not.toMatch(/\+2126\d{8}/);
  });
});

describe("push devices (§39)", () => {
  it("a user registers and revokes only their own devices; the token is never returned", async () => {
    const a = await actorFor(db, nextPhone());
    const b = await actorFor(db, nextPhone());
    const ca = await sessionCookieFor(db, a.userId);
    const r = await call(pushRegister, { cookie: ca, body: { platform: "web", token: "a".repeat(64) } });
    expect(JSON.stringify(r.json)).not.toContain("a".repeat(64));
    const id = (r.json.data as { id: string }).id;
    expect((await call(pushRevoke, { method: "DELETE", cookie: await sessionCookieFor(db, b.userId), params: { id } })).status).toBe(404);
    expect((await call(pushRevoke, { method: "DELETE", cookie: ca, params: { id } })).status).toBe(200);
  });
});

describe("language never changes money, identity or authorization (§48)", () => {
  it("the same request in en, fr, ar returns identical amounts, references and access decisions", async () => {
    const w = await world();
    const other = await merchantWithShop(db, "Other");
    const otherCookie = await sessionCookieFor(db, other.ctx.userId);
    const views = [];
    for (const locale of ["en", "fr", "ar"] as const) {
      await call(localeRoute, { cookie: w.cookie, body: { locale } });
      const acc = await call(accountGet, { method: "GET", cookie: w.cookie, params: { id: w.c.id } });
      const rec = await call(receiptRoute, { method: "GET", cookie: w.cookie, params: { id: w.t.transaction.id } });
      views.push({ balance: (acc.json.data as { balanceMinor: number }).balanceMinor, reference: (rec.json.data as { reference: string }).reference });
      // A language cookie never grants access to another shop.
      const denied = await call(accountGet, { method: "GET", cookie: `${otherCookie}; kredi_locale=${locale}`, params: { id: w.c.id } });
      expect(denied.status).toBe(404);
    }
    expect(views).toEqual([views[0], views[0], views[0]]);
    expect(views[0]).toEqual({ balance: 15_000, reference: w.t.transaction.reference });
  });
});
