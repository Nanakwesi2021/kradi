import { beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import { auditLogs, ledgerTransactions, qrTokens, users } from "@/server/db/schema";
import { POST as qrResolveRoute } from "@/app/api/qr/resolve/route";
import { GET as txListRoute } from "@/app/api/transactions/route";
import { GET as receiptRoute } from "@/app/api/transactions/[id]/receipt/route";
import { GET as txRoute } from "@/app/api/transactions/[id]/route";
import { issueCustomerQr, resolveCustomerQr } from "@/server/domain/qr";
import { listShopLedger, postCredit, recordPayment, reverseTransaction } from "@/server/domain/ledger";
import { AppError } from "@/server/errors";
import { sha256 } from "@/server/secret";
import { actorFor, call, customerIn, freshDb, merchantWithShop, nextPhone, op, sessionCookieFor } from "../helpers";

let db: Db;
beforeEach(async () => {
  db = await freshDb();
});

const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
    return "OK";
  } catch (e) {
    return e instanceof AppError ? e.code : String(e);
  }
};
const credit = (amountMinor: number) => ({ amountMinor, operationId: op(), overrideLimit: false, notify: false });

describe("QR identification (§24, §25)", () => {
  it("customer shows QR → merchant scans → account; the payload carries nothing personal or financial", async () => {
    const { ctx } = await merchantWithShop(db);
    const phone = nextPhone();
    const c = await customerIn(db, ctx, { name: "Karima Tazi", phone });
    await postCredit(db, ctx, c.id, credit(12_345));
    const customer = await actorFor(db, phone);
    const qr = await issueCustomerQr(db, customer, c.id);
    for (const secret of [phone, phone.slice(4), "Karima", "12345", "123,45", c.id, ctx.shop.id]) expect(qr.payload).not.toContain(secret);
    // Only a hash is stored.
    const token = qr.payload.slice("kredi:c:".length);
    const [stored] = await db.select().from(qrTokens).where(eq(qrTokens.tokenHash, sha256(token)));
    expect(stored).toBeTruthy();
    expect(JSON.stringify(stored)).not.toContain(token);

    const r = await call(qrResolveRoute, { cookie: await sessionCookieFor(db, ctx.userId), body: { token: qr.payload } });
    expect(r.status).toBe(200);
    expect((r.json.data as { id: string; balanceMinor: number }).id).toBe(c.id);
    expect((r.json.data as { balanceMinor: number }).balanceMinor).toBe(12_345);
  });

  it("is single use: a replayed (photographed) QR is refused", async () => {
    const { ctx } = await merchantWithShop(db);
    const phone = nextPhone();
    const c = await customerIn(db, ctx, { phone });
    const qr = await issueCustomerQr(db, await actorFor(db, phone), c.id);
    expect((await resolveCustomerQr(db, ctx, qr.payload)).id).toBe(c.id);
    expect(await codeOf(resolveCustomerQr(db, ctx, qr.payload))).toBe("QR_USED");
    // Two simultaneous scans of a fresh QR: exactly one wins.
    const qr2 = await issueCustomerQr(db, await actorFor(db, phone), c.id);
    const both = await Promise.all([codeOf(resolveCustomerQr(db, ctx, qr2.payload)), codeOf(resolveCustomerQr(db, ctx, qr2.payload))]);
    expect(both.sort()).toEqual(["OK", "QR_USED"]);
  });

  it("expired, foreign-shop and malformed QR are refused and audited; the foreign one looks unknown", async () => {
    const a = await merchantWithShop(db, "A");
    const b = await merchantWithShop(db, "B");
    const phone = nextPhone();
    const c = await customerIn(db, a.ctx, { phone });
    const customer = await actorFor(db, phone);
    const qr = await issueCustomerQr(db, customer, c.id);
    expect(await codeOf(resolveCustomerQr(db, b.ctx, qr.payload))).toBe("QR_INVALID");
    expect(await codeOf(resolveCustomerQr(db, a.ctx, "kredi:c:../../etc/passwd"))).toBe("QR_INVALID");
    expect(await codeOf(resolveCustomerQr(db, a.ctx, "https://evil.example/?x=1"))).toBe("QR_INVALID");
    await db.update(qrTokens).set({ expiresAt: new Date(Date.now() - 1) });
    expect(await codeOf(resolveCustomerQr(db, a.ctx, qr.payload))).toBe("QR_EXPIRED");
    const rejected = await db.select().from(auditLogs).where(eq(auditLogs.action, "qr.rejected"));
    expect(rejected.length).toBe(4);
    // A customer cannot issue a QR for someone else's account.
    expect(await codeOf(issueCustomerQr(db, customer, (await customerIn(db, a.ctx)).id))).toBe("NOT_FOUND");
  });

  it("scanning is rate-limited per merchant user", async () => {
    const { ctx } = await merchantWithShop(db);
    const codes: string[] = [];
    for (let i = 0; i < 32; i++) codes.push(await codeOf(resolveCustomerQr(db, ctx, "kredi:c:not-a-real-token-at-all-xx")));
    expect(codes.slice(0, 30).every((c) => c === "QR_INVALID")).toBe(true);
    expect(codes.slice(30)).toEqual(["RATE_LIMITED", "RATE_LIMITED"]);
  });
});

describe("merchant transaction history (§20, §41, §42)", () => {
  async function seeded() {
    const { ctx } = await merchantWithShop(db, "A", null);
    const c1 = await customerIn(db, ctx, { name: "Un" });
    const c2 = await customerIn(db, ctx, { name: "Deux" });
    const a = await postCredit(db, ctx, c1.id, credit(1_000));
    const b = await postCredit(db, ctx, c2.id, credit(2_000));
    const p = await recordPayment(db, ctx, c1.id, { amountMinor: 500, method: "cash", operationId: op(), notify: false });
    const rv = await reverseTransaction(db, ctx, b.transaction.id, { reason: "duplicate", operationId: op() });
    return { ctx, c1, c2, a, b, p, rv, cookie: await sessionCookieFor(db, ctx.userId) };
  }
  const list = async (cookie: string, qs: string) => {
    const r = await call(txListRoute, { method: "GET", cookie, path: `/api/transactions?${qs}` });
    expect(r.status, qs).toBe(200);
    return r.json.data as { items: { id: string; type: string; status: string; accountId: string }[]; next: { at: string; id: string } | null };
  };

  it("filters by type, state, customer and date range on the server", async () => {
    const s = await seeded();
    expect((await list(s.cookie, "")).items).toHaveLength(4);
    expect((await list(s.cookie, "filter=credits")).items.map((x) => x.id).sort()).toEqual([s.a.transaction.id, s.b.transaction.id].sort());
    expect((await list(s.cookie, "filter=payments")).items.map((x) => x.id)).toEqual([s.p.transaction.id]);
    expect((await list(s.cookie, "filter=reversals")).items.map((x) => x.id)).toEqual([s.rv.transaction.id]);
    expect((await list(s.cookie, "status=reversed")).items.map((x) => x.id)).toEqual([s.b.transaction.id]);
    expect((await list(s.cookie, "filter=credits&status=posted")).items.map((x) => x.id)).toEqual([s.a.transaction.id]);
    expect((await list(s.cookie, `account=${s.c1.id}`)).items.every((x) => x.accountId === s.c1.id)).toBe(true);
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Casablanca" }).format(new Date());
    expect((await list(s.cookie, `from=${today}&to=${today}`)).items).toHaveLength(4);
    expect((await list(s.cookie, "from=2020-01-01&to=2020-01-31")).items).toHaveLength(0);
    // Garbage parameters are ignored, never interpolated.
    expect((await list(s.cookie, "filter=';drop table x;--&from=yesterday&account=1 or 1=1&beforeAt=x&beforeId=y")).items).toHaveLength(4);
  });

  it("keyset pagination does not skip rows that share a millisecond", async () => {
    const { ctx } = await merchantWithShop(db, "A", null);
    const c = await customerIn(db, ctx);
    for (let i = 0; i < 45; i++) await postCredit(db, ctx, c.id, credit(100 + i));
    // Force 15 rows onto one identical millisecond with different microseconds (raw maintenance
    // update bypasses the append-only trigger only for this test's fixture setup).
    await db.execute(sql.raw("alter table ledger_transactions disable trigger user"));
    await db.execute(
      sql.raw("update ledger_transactions set created_at = timestamptz '2099-10-01 10:00:00.123' + (account_seq % 15) * interval '1 microsecond' where account_seq <= 15"),
    );
    await db.execute(sql.raw("alter table ledger_transactions enable trigger user"));
    const seen: string[] = [];
    let before: { at: string; id: string } | undefined;
    for (let i = 0; i < 10; i++) {
      const page = await listShopLedger(db, ctx.shop.id, { before, limit: 7 });
      seen.push(...page.items.map((x) => x.id));
      if (!page.next) break;
      before = page.next;
    }
    expect(seen.length).toBe(45);
    expect(new Set(seen).size).toBe(45);
  });

  it("transaction detail and receipt come from the ledger, and are shop-scoped", async () => {
    const s = await seeded();
    const other = await merchantWithShop(db, "B");
    const otherCookie = await sessionCookieFor(db, other.ctx.userId);
    const detail = await call(txRoute, { method: "GET", cookie: s.cookie, params: { id: s.rv.transaction.id } });
    expect(detail.status).toBe(200);
    const receipt = await call(receiptRoute, { method: "GET", cookie: s.cookie, params: { id: s.p.transaction.id }, path: "/api/x" });
    const text = (receipt.json.data as { text: string }).text;
    for (const part of ["Reçu KREDI", "Boutique : A", "Client : Un", "Paiement", "−5,00", s.p.transaction.reference, "Solde avant : 10,00", "Solde après : 5,00", "Enregistré"]) {
      expect(text, part).toContain(part);
    }
    expect(text).not.toMatch(/\+212/);
    // Download format.
    const req = new Request(`https://kredi.test/api/transactions/${s.p.transaction.id}/receipt?format=txt`, { headers: { host: "kredi.test", cookie: s.cookie } });
    const file = await receiptRoute(req, { params: Promise.resolve({ id: s.p.transaction.id }) });
    expect(file.headers.get("content-disposition")).toContain(`KREDI-${s.p.transaction.reference}.txt`);
    expect(await file.text()).toBe(text);
    // Another shop: not found, for both the detail and the receipt.
    expect((await call(txRoute, { method: "GET", cookie: otherCookie, params: { id: s.p.transaction.id } })).status).toBe(404);
    expect((await call(receiptRoute, { method: "GET", cookie: otherCookie, params: { id: s.p.transaction.id } })).status).toBe(404);
    // Arabic receipt (the signed-in user's language).
    await db.update(users).set({ locale: "ar" }).where(eq(users.id, s.ctx.userId));
    const ar = await call(receiptRoute, { method: "GET", cookie: s.cookie, params: { id: s.p.transaction.id } });
    expect((ar.json.data as { text: string }).text).toContain("وصل KREDI");
    expect(await db.select().from(ledgerTransactions)).toHaveLength(4);
  });
});
