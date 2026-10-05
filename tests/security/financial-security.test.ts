import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import { ledgerTransactions, sessions } from "@/server/db/schema";
import { POST as creditRoute } from "@/app/api/accounts/[id]/credit/route";
import { POST as paymentRoute } from "@/app/api/accounts/[id]/payment/route";
import { GET as accountRoute } from "@/app/api/accounts/[id]/route";
import { GET as ledgerRoute } from "@/app/api/accounts/[id]/ledger/route";
import { GET as limitGet, PATCH as limitPatch } from "@/app/api/accounts/[id]/limit/route";
import { POST as reversalRoute } from "@/app/api/transactions/[id]/reversal/route";
import { GET as txRoute } from "@/app/api/transactions/[id]/route";
import { GET as byRefRoute } from "@/app/api/transactions/by-reference/[ref]/route";
import { GET as txListRoute } from "@/app/api/transactions/route";
import { GET as summaryRoute } from "@/app/api/shops/summary/route";
import { PATCH as disputeRoute } from "@/app/api/disputes/[id]/route";
import { POST as reconcileRoute } from "@/app/api/admin/reconcile/route";
import { GET as adminTxRoute } from "@/app/api/admin/transactions/[ref]/route";
import { GET as myLedgerRoute } from "@/app/api/me/accounts/[id]/ledger/route";
import { postCredit } from "@/server/domain/ledger";
import { openDispute } from "@/server/domain/portal";
import { actorFor, call, customerIn, freshDb, merchantWithShop, nextPhone, op, sessionCookieFor, staffOf, grantAdmin } from "../helpers";

let db: Db;
beforeEach(async () => {
  db = await freshDb();
});

async function world() {
  const a = await merchantWithShop(db, "A");
  const b = await merchantWithShop(db, "B");
  const phoneA = nextPhone();
  const ca = await customerIn(db, a.ctx, { phone: phoneA, limit: 100_000 });
  const cb = await customerIn(db, b.ctx);
  const ta = await postCredit(db, a.ctx, ca.id, { amountMinor: 5_000, operationId: op(), overrideLimit: false, notify: false });
  const customerA = await actorFor(db, phoneA);
  const dispute = await openDispute(db, customerA, ca.id, ta.transaction.id, { reason: "wrong_amount" });
  return {
    a,
    b,
    ca,
    cb,
    ta,
    dispute,
    cookieA: await sessionCookieFor(db, a.ctx.userId),
    cookieB: await sessionCookieFor(db, b.ctx.userId),
    cookieCustomerA: await sessionCookieFor(db, customerA.userId),
  };
}

const rows = async (accountId: string) => (await db.select().from(ledgerTransactions).where(eq(ledgerTransactions.accountId, accountId))).length;

describe("IDOR / cross-tenant: merchant B probing merchant A's ids", () => {
  it("every read and write endpoint answers 404 and changes nothing", async () => {
    const w = await world();
    const cookie = w.cookieB;
    const id = w.ca.id;
    const txId = w.ta.transaction.id;
    const probes = [
      call(accountRoute, { method: "GET", params: { id }, cookie }),
      call(ledgerRoute, { method: "GET", params: { id }, cookie }),
      call(limitGet, { method: "GET", params: { id }, cookie }),
      call(limitPatch, { method: "PATCH", params: { id }, cookie, body: { creditLimitMinor: 0 } }),
      call(creditRoute, { params: { id }, cookie, body: { amountMinor: 100, operationId: op() } }),
      call(paymentRoute, { params: { id }, cookie, body: { amountMinor: 100, method: "cash", operationId: op() } }),
      call(txRoute, { method: "GET", params: { id: txId }, cookie }),
      call(byRefRoute, { method: "GET", params: { ref: w.ta.transaction.reference }, cookie }),
      call(reversalRoute, { params: { id: txId }, cookie, body: { reason: "duplicate", operationId: op() } }),
      call(disputeRoute, { method: "PATCH", params: { id: w.dispute.id }, cookie, body: { status: "rejected" } }),
    ];
    for (const r of await Promise.all(probes)) expect([r.status, r.json.error?.code]).toEqual([404, "NOT_FOUND"]);
    expect(await rows(id)).toBe(1);
    // B's own lists contain nothing of A.
    const list = await call(txListRoute, { method: "GET", cookie });
    expect((list.json.data as { items: unknown[] }).items).toHaveLength(0);
    const summary = await call(summaryRoute, { method: "GET", cookie });
    expect((summary.json.data as { outstandingMinor: number }).outstandingMinor).toBe(0);
  });

  it("a customer can read only their own ledger, and no merchant endpoint at all", async () => {
    const w = await world();
    const own = await call(myLedgerRoute, { method: "GET", params: { id: w.ca.id }, cookie: w.cookieCustomerA });
    expect(own.status).toBe(200);
    const other = await call(myLedgerRoute, { method: "GET", params: { id: w.cb.id }, cookie: w.cookieCustomerA });
    expect(other.status).toBe(404);
    for (const r of [
      await call(creditRoute, { params: { id: w.ca.id }, cookie: w.cookieCustomerA, body: { amountMinor: 1, operationId: op() } }),
      await call(paymentRoute, { params: { id: w.ca.id }, cookie: w.cookieCustomerA, body: { amountMinor: 1, method: "cash", operationId: op() } }),
      await call(limitPatch, { method: "PATCH", params: { id: w.ca.id }, cookie: w.cookieCustomerA, body: { creditLimitMinor: 10_000_000 } }),
      await call(reversalRoute, { params: { id: w.ta.transaction.id }, cookie: w.cookieCustomerA, body: { reason: "duplicate", operationId: op() } }),
    ]) {
      expect(r.json.error?.code).toBe("SHOP_REQUIRED");
    }
    expect(await rows(w.ca.id)).toBe(1);
  });
});

describe("role escalation", () => {
  it("staff cannot reverse, change limits, override limits, resolve disputes, read reports or use admin tools", async () => {
    const w = await world();
    const staff = await staffOf(db, w.a.ctx);
    const cookie = await sessionCookieFor(db, staff.userId);
    expect((await call(reversalRoute, { params: { id: w.ta.transaction.id }, cookie, body: { reason: "duplicate", operationId: op() } })).status).toBe(403);
    expect((await call(limitPatch, { method: "PATCH", params: { id: w.ca.id }, cookie, body: { creditLimitMinor: 9_999_999 } })).status).toBe(403);
    expect(
      (await call(creditRoute, { params: { id: w.ca.id }, cookie, body: { amountMinor: 200_000, operationId: op(), overrideLimit: true, overrideReason: "moi" } })).status,
    ).toBe(403);
    expect((await call(disputeRoute, { method: "PATCH", params: { id: w.dispute.id }, cookie, body: { status: "resolved" } })).status).toBe(403);
    expect((await call(reconcileRoute, { cookie, body: {} })).status).toBe(403);
    expect((await call(adminTxRoute, { method: "GET", params: { ref: w.ta.transaction.reference }, cookie })).status).toBe(403);
    const summary = await call(summaryRoute, { method: "GET", cookie });
    expect((summary.json.data as { outstandingMinor: number | null }).outstandingMinor).toBeNull();
    // An owner is not an admin either.
    expect((await call(reconcileRoute, { cookie: w.cookieA, body: {} })).status).toBe(403);
  });

  it("a platform admin can reconcile (and only through the admin flag)", async () => {
    const w = await world();
    const admin = await actorFor(db);
    await grantAdmin(db, admin.userId);
    const r = await call(reconcileRoute, { cookie: await sessionCookieFor(db, admin.userId), body: {} });
    expect(r.status).toBe(200);
    expect((r.json.data as { mismatches: unknown[]; accountsChecked: number }).mismatches).toHaveLength(0);
    expect(w).toBeTruthy();
  });
});

describe("amount, currency and payload manipulation", () => {
  it("refuses strings, floats, negatives, exponents, overflow, wrong currency and smuggled fields", async () => {
    const w = await world();
    const params = { id: w.ca.id };
    const bad: unknown[] = [
      { amountMinor: "5000", operationId: op() },
      { amountMinor: 50.5, operationId: op() },
      { amountMinor: -5_000, operationId: op() },
      { amountMinor: 0, operationId: op() },
      { amountMinor: 1e21, operationId: op() },
      { amountMinor: 5_000, operationId: op(), currency: "EUR" },
      { amountMinor: 5_000, operationId: op(), balanceAfterMinor: 0 },
      { amountMinor: 5_000, operationId: op(), shopId: w.b.ctx.shop.id },
      { amountMinor: 5_000, operationId: op(), effectMinor: -5_000 },
      { amountMinor: 5_000, operationId: "not-a-uuid" },
      { amountMinor: 5_000 },
    ];
    for (const body of bad) {
      const r = await call(creditRoute, { params, cookie: w.cookieA, body });
      expect([r.status, r.json.error?.code], JSON.stringify(body)).toEqual([422, "VALIDATION"]);
      expect(typeof r.json.error?.message).toBe("string");
      expect((r.json.error as { requestId?: string }).requestId).toMatch(/^[0-9a-f-]{36}$/);
    }
    expect(await rows(w.ca.id)).toBe(1);
    // MAD is accepted explicitly.
    const ok = await call(creditRoute, { params, cookie: w.cookieA, body: { amountMinor: 1, operationId: op(), currency: "MAD" } });
    expect(ok.status).toBe(200);
  });

  it("replay returns the same reference; the same key with a different amount is refused", async () => {
    const w = await world();
    const params = { id: w.ca.id };
    const body = { amountMinor: 1_234, operationId: op() };
    const first = await call(creditRoute, { params, cookie: w.cookieA, body });
    const second = await call(creditRoute, { params, cookie: w.cookieA, body });
    expect(first.json.status).toBe("posted");
    expect(second.json.status).toBe("replayed");
    expect(second.json.reference).toBe(first.json.reference);
    const tampered = await call(creditRoute, { params, cookie: w.cookieA, body: { ...body, amountMinor: 99_999 } });
    expect([tampered.status, tampered.json.error?.code]).toEqual([409, "IDEMPOTENCY_MISMATCH"]);
    // Same key reused for a payment is refused as well.
    const crossType = await call(paymentRoute, { params, cookie: w.cookieA, body: { amountMinor: 1_234, method: "cash", operationId: body.operationId } });
    expect(crossType.json.error?.code).toBe("IDEMPOTENCY_MISMATCH");
    expect(await rows(w.ca.id)).toBe(2);
  });

  it("missing session → 401, expired session → 401, foreign origin → 403, and nothing is written", async () => {
    const w = await world();
    const params = { id: w.ca.id };
    const body = { amountMinor: 100, operationId: op() };
    expect((await call(creditRoute, { params, body })).status).toBe(401);
    await db.update(sessions).set({ expiresAt: new Date(Date.now() - 1) }).where(eq(sessions.userId, w.a.ctx.userId));
    expect((await call(creditRoute, { params, body, cookie: w.cookieA })).json.error?.code).toBe("SESSION_EXPIRED");
    expect((await call(creditRoute, { params, body, cookie: w.cookieB, origin: "https://evil.example" })).status).toBe(403);
    expect(await rows(w.ca.id)).toBe(1);
  });

  it("success envelope carries data, reference, status and requestId; errors never leak internals", async () => {
    const w = await world();
    const r = await call(creditRoute, { params: { id: w.ca.id }, cookie: w.cookieA, body: { amountMinor: 10, operationId: op() } });
    expect(Object.keys(r.json).sort()).toEqual(["data", "reference", "requestId", "status"]);
    expect(r.headers.get("x-request-id")).toBe(r.json.requestId);
    const notJson = await call(creditRoute, { params: { id: w.ca.id }, cookie: w.cookieA, body: "}{" });
    expect(JSON.stringify(notJson.json)).not.toMatch(/stack|postgres|drizzle|select |insert /i);
  });
});
