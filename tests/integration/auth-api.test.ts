import { beforeEach, describe, expect, it } from "vitest";
import { desc, eq } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import { devOutbox, ledgerTransactions, sessions } from "@/server/db/schema";
import { POST as requestOtpRoute } from "@/app/api/auth/request-otp/route";
import { POST as verifyOtpRoute } from "@/app/api/auth/verify-otp/route";
import { POST as logoutRoute } from "@/app/api/auth/logout/route";
import { POST as creditRoute } from "@/app/api/accounts/[id]/credit/route";
import { POST as customersPost, GET as customersGet } from "@/app/api/customers/route";
import { POST as syncRoute } from "@/app/api/sync/route";
import { POST as reversalRoute } from "@/app/api/transactions/[id]/reversal/route";
import { POST as payRoute } from "@/app/api/me/payments/route";
import { actorFromToken, SESSION_COOKIE } from "@/server/auth/service";
import { call, customerIn, freshDb, merchantWithShop, nextPhone, op, sessionCookieFor, staffOf } from "../helpers";

let db: Db;
beforeEach(async () => {
  db = await freshDb();
});

async function lastCode(phone: string) {
  const [m] = await db.select().from(devOutbox).where(eq(devOutbox.recipientPhone, phone)).orderBy(desc(devOutbox.createdAt)).limit(1);
  return /(\d{6})/.exec(m!.body)![1]!;
}

describe("authentication", () => {
  it("phone + OTP opens a session; a code works once; wrong codes are counted", async () => {
    const phone = "0661982214";
    const r = await call(requestOtpRoute, { body: { phone } });
    expect(r.status).toBe(200);
    const code = await lastCode("+212661982214");

    const wrong = await call(verifyOtpRoute, { body: { phone, code: code === "000000" ? "111111" : "000000" } });
    expect(wrong.status).toBe(422);
    expect(wrong.json.error?.code).toBe("OTP_INVALID");
    expect(wrong.json.error?.details?.attemptsLeft).toBe(4);

    const ok = await call(verifyOtpRoute, { body: { phone, code } });
    expect(ok.status).toBe(200);
    expect((ok.json.data as { next: string }).next).toBe("/onboarding");
    // Regression: the session cookie must actually be sent, HttpOnly and SameSite.
    const cookies = ok.headers.getSetCookie();
    const session = cookies.find((c) => c.startsWith(`${SESSION_COOKIE}=`));
    expect(session).toMatch(/HttpOnly/);
    expect(session).toMatch(/SameSite=Lax/);
    expect(ok.headers.get("cache-control")).toBe("no-store");

    const reused = await call(verifyOtpRoute, { body: { phone, code } });
    expect(reused.json.error?.code).toBe("OTP_EXPIRED");
  });

  it("rate-limits OTP requests per phone", async () => {
    const phone = nextPhone();
    for (let i = 0; i < 3; i++) expect((await call(requestOtpRoute, { body: { phone } })).status).toBe(200);
    const blocked = await call(requestOtpRoute, { body: { phone } });
    expect(blocked.status).toBe(429);
    expect(blocked.json.error?.code).toBe("RATE_LIMITED");
  });

  it("logout revokes the session server-side", async () => {
    const { owner } = await merchantWithShop(db);
    const cookie = await sessionCookieFor(db, owner.userId);
    const token = cookie.split("=")[1]!;
    expect(await actorFromToken(db, token, "t")).not.toBeNull();
    expect((await call(logoutRoute, { cookie })).status).toBe(200);
    expect(await actorFromToken(db, token, "t")).toBeNull();
  });

  it("expired sessions are refused", async () => {
    const { owner } = await merchantWithShop(db);
    const cookie = await sessionCookieFor(db, owner.userId);
    await db.update(sessions).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(sessions.userId, owner.userId));
    const r = await call(customersGet, { method: "GET", cookie });
    expect(r.status).toBe(401);
    expect(r.json.error?.code).toBe("SESSION_EXPIRED");
  });
});

describe("API guards", () => {
  it("money endpoints require a session, the same origin and a shop membership", async () => {
    const { ctx } = await merchantWithShop(db);
    const c = await customerIn(db, ctx);
    const body = { amountMinor: 2_800, operationId: op() };
    const params = { id: c.id };

    expect((await call(creditRoute, { body, params })).status).toBe(401);
    const cookie = await sessionCookieFor(db, ctx.userId);
    const csrf = await call(creditRoute, { body, params, cookie, origin: "https://evil.example" });
    expect(csrf.status).toBe(403);
    expect((await call(creditRoute, { body, params, cookie, origin: null })).status).toBe(403);
    const ok = await call(creditRoute, { body, params, cookie });
    expect(ok.status).toBe(200);
  });

  it("a customer cannot modify their own balance", async () => {
    const { ctx } = await merchantWithShop(db);
    const phone = nextPhone();
    const c = await customerIn(db, ctx, { phone });
    const { actorFor } = await import("../helpers");
    const customer = await actorFor(db, phone);
    const cookie = await sessionCookieFor(db, customer.userId);
    // Customers have no shop membership, so every merchant money endpoint refuses them.
    const r = await call(creditRoute, { body: { amountMinor: 100, operationId: op() }, params: { id: c.id }, cookie });
    expect(r.json.error?.code).toBe("SHOP_REQUIRED");
    // Online payment: a status or balance in the body is refused, and without a configured
    // provider a well-formed request is refused honestly (no fake success).
    const tampered = await call(payRoute, { body: { accountId: c.id, amountMinor: 100, idempotencyKey: op(), status: "succeeded" }, cookie });
    expect(tampered.json.error?.code).toBe("VALIDATION");
    const pay = await call(payRoute, { body: { accountId: c.id, amountMinor: 100, idempotencyKey: op() }, cookie });
    expect(pay.json.error?.code).toBe("PAYMENT_UNAVAILABLE");
    const rows = await db.select().from(ledgerTransactions).where(eq(ledgerTransactions.accountId, c.id));
    expect(rows).toHaveLength(0);
  });

  it("client-supplied balances and malformed amounts are ignored or refused", async () => {
    const { ctx } = await merchantWithShop(db);
    const c = await customerIn(db, ctx);
    const cookie = await sessionCookieFor(db, ctx.userId);
    const params = { id: c.id };
    // Strict schemas: smuggled fields are refused, never silently applied or ignored.
    const forged = await call(creditRoute, {
      body: { amountMinor: 2_800, operationId: op(), balanceMinor: 0, balanceAfterMinor: -999 },
      params,
      cookie,
    });
    expect(forged.status).toBe(422);
    expect(forged.json.error?.code).toBe("VALIDATION");
    const ok = await call(creditRoute, { body: { amountMinor: 2_800, operationId: op() }, params, cookie });
    expect((ok.json.data as { account: { balanceMinor: number } }).account.balanceMinor).toBe(2_800);

    for (const amountMinor of [-100, 0, 28.5, "2800", 1e20]) {
      const r = await call(creditRoute, { body: { amountMinor, operationId: op() }, params, cookie });
      expect(r.status).toBe(422);
      expect(r.json.error?.code).toBe("VALIDATION");
    }
    const notUuid = await call(creditRoute, { body: { amountMinor: 100, operationId: op() }, params: { id: "1 or 1=1" }, cookie });
    expect(notUuid.status).toBe(404);
  });

  it("duplicate customers are detected whatever the phone format", async () => {
    const { ctx } = await merchantWithShop(db);
    const cookie = await sessionCookieFor(db, ctx.userId);
    const first = await call(customersPost, { body: { name: "Hassan Benali", phone: "0661982214" }, cookie });
    expect(first.status).toBe(200);
    const dup = await call(customersPost, { body: { name: "Hassan B.", phone: "+212 6 61 98 22 14" }, cookie });
    expect(dup.status).toBe(409);
    expect(dup.json.error?.code).toBe("DUPLICATE_CUSTOMER");
    expect((dup.json.error?.details?.existing as { name: string }).name).toBe("Hassan Benali");
    expect(typeof (dup.json.error as { message?: string }).message).toBe("string");
  });

  it("errors never leak internals", async () => {
    const { ctx } = await merchantWithShop(db);
    const cookie = await sessionCookieFor(db, ctx.userId);
    const r = await call(customersPost, { body: "not json at all", cookie });
    expect(JSON.stringify(r.json)).not.toMatch(/stack|postgres|drizzle|sql/i);
  });

  it("staff get FORBIDDEN from the reversal endpoint", async () => {
    const { ctx } = await merchantWithShop(db);
    const staff = await staffOf(db, ctx);
    const c = await customerIn(db, ctx);
    const cookie = await sessionCookieFor(db, staff.userId);
    const posted = await call(creditRoute, { body: { amountMinor: 1_000, operationId: op() }, params: { id: c.id }, cookie });
    const txId = (posted.json.data as { transaction: { id: string } }).transaction.id;
    const r = await call(reversalRoute, { body: { reason: "duplicate", operationId: op() }, params: { id: txId }, cookie });
    expect(r.status).toBe(403);
  });
});

describe("offline sync", () => {
  it("replaying a batch applies each operation once and reports business rejections", async () => {
    const { ctx } = await merchantWithShop(db);
    const c = await customerIn(db, ctx, { limit: 5_000 });
    const cookie = await sessionCookieFor(db, ctx.userId);
    const ops = [
      { kind: "credit", accountId: c.id, body: { amountMinor: 3_000, operationId: op() } },
      { kind: "cashSale", body: { amountMinor: 1_500, operationId: op() } },
      { kind: "credit", accountId: c.id, body: { amountMinor: 3_000, operationId: op() } }, // over limit
    ];
    const first = await call(syncRoute, { body: { operations: ops }, cookie });
    const statuses = (first.json.data as { results: { status: string; code?: string }[] }).results;
    expect(statuses.map((s) => s.status)).toEqual(["applied", "applied", "rejected"]);
    expect(statuses[2]!.code).toBe("CREDIT_LIMIT_EXCEEDED");

    const again = await call(syncRoute, { body: { operations: ops.slice(0, 2) }, cookie });
    expect((again.json.data as { results: { status: string }[] }).results.map((s) => s.status)).toEqual(["replayed", "replayed"]);
    const rows = await db.select().from(ledgerTransactions).where(eq(ledgerTransactions.accountId, c.id));
    expect(rows).toHaveLength(1);
  });
});

it("session cookie name is stable", () => {
  expect(SESSION_COOKIE).toBe("kredi_session");
});
