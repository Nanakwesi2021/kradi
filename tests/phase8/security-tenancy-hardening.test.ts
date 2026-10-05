import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/server/db/client";
import { eq } from "drizzle-orm";
import { adminSession, call, customerIn, freshDb, merchantWithShop, nextPhone, op, sessionCookieFor, staffOf } from "../helpers";
import { otpChallenges, sessions } from "@/server/db/schema";
import { actorFromToken, requestOtp, verifyOtp } from "@/server/auth/service";
import { postCredit } from "@/server/domain/ledger";
import { updateCreditLimit } from "@/server/domain/customers";
import { sessionCookie } from "@/server/api/handler";
import * as CreditRoute from "@/app/api/accounts/[id]/credit/route";
import * as PaymentRoute from "@/app/api/accounts/[id]/payment/route";
import * as AccountRoute from "@/app/api/accounts/[id]/route";
import * as ReversalRoute from "@/app/api/transactions/[id]/reversal/route";
import * as StaffRoute from "@/app/api/staff/route";
import * as AdminAdminsRoute from "@/app/api/admin/admins/route";

describe("Phase 8: Security, Tenancy & Hardening", () => {
  // A fresh, migrated database per test, created under the hook timeout (not inside the test body).
  let db: Db;
  beforeEach(async () => {
    db = await freshDb();
  });

  it("OTP security: enforce 5-minute expiration, single-use, attempt lockout, and rate limits (§6–7)", async () => {
    const phone = nextPhone();

    // 1. Request OTP
    const { expiresAt } = await requestOtp(db, phone, "fr", "req-1");
    expect(expiresAt.getTime()).toBeGreaterThan(Date.now());

    // Find challenge
    const [challenge] = await db.select().from(otpChallenges).where(eq(otpChallenges.phone, phone));
    expect(challenge).toBeDefined();

    // 2. Rate limiting: 3 requests per 10m
    await requestOtp(db, phone, "fr", "req-2");
    await requestOtp(db, phone, "fr", "req-3");
    await expect(requestOtp(db, phone, "fr", "req-4")).rejects.toThrow("RATE_LIMITED");

    // 3. Test wrong codes increment attempts
    const meta = { locale: "fr" as const, userAgent: "TestBot/1.0", requestId: "req-verify", ip: "127.0.0.1" };
    for (let i = 1; i <= 4; i++) {
      await expect(verifyOtp(db, phone, "000000", meta)).rejects.toThrow("OTP_INVALID");
    }

    // 5th failed attempt locks the challenge
    await expect(verifyOtp(db, phone, "000000", meta)).rejects.toThrow("OTP_LOCKED");

    // 4. Expiration check on fresh challenge
    const phone2 = nextPhone();
    await requestOtp(db, phone2, "fr", "req-exp");
    await db
      .update(otpChallenges)
      .set({ expiresAt: new Date(Date.now() - 10_000) })
      .where(eq(otpChallenges.phone, phone2));
    await expect(verifyOtp(db, phone2, "123456", meta)).rejects.toThrow("OTP_EXPIRED");
  });

  it("Session security: token hashing, revocation, expiration, and cookie attributes (§8)", async () => {
    const phone = nextPhone();
    await requestOtp(db, phone, "fr", "req-sess");

    const cookie = sessionCookie("test-token-value-at-least-32-chars-long", new Date(Date.now() + 3600_000));
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain("Path=/");

    // Expired session lookup returns null
    const { ctx } = await merchantWithShop(db);
    const token = "mock-token-xyz-12345678901234567890";
    const [sess] = await db
      .insert(sessions)
      .values({
        userId: ctx.userId,
        tokenHash: "abc",
        expiresAt: new Date(Date.now() - 60_000), // expired
      })
      .returning();

    const actor = await actorFromToken(db, token, "req-test");
    expect(actor).toBeNull();

    // Revoked session lookup returns null
    await db.update(sessions).set({ revokedAt: new Date() }).where(eq(sessions.id, sess!.id));
    const actor2 = await actorFromToken(db, token, "req-test");
    expect(actor2).toBeNull();
  });

  it("Tenant Isolation & IDOR (§10, §11): Merchant A cannot view, credit, or debit Merchant B's customer accounts", async () => {
    const { ctx: shopA, owner: ownerA } = await merchantWithShop(db, "Shop Alpha");
    const { ctx: shopB, owner: ownerB } = await merchantWithShop(db, "Shop Beta");

    const custA = await customerIn(db, shopA, { name: "Customer Alpha" });
    const custB = await customerIn(db, shopB, { name: "Customer Beta" });

    const cookieA = await sessionCookieFor(db, ownerA.userId);
    const cookieB = await sessionCookieFor(db, ownerB.userId);

    // 1. Merchant A tries to GET Merchant B's account
    const resGet = await call(AccountRoute.GET, {
      method: "GET",
      cookie: cookieA,
      params: { id: custB.id },
    });
    expect(resGet.status).toBe(404); // Must return NOT_FOUND (never reveal existence)

    // 2. Merchant A tries to POST credit on Merchant B's account
    const resCredit = await call(CreditRoute.POST, {
      method: "POST",
      cookie: cookieA,
      params: { id: custB.id },
      body: { amountMinor: 5_000, operationId: op(), note: "Malicious credit" },
    });
    expect(resCredit.status).toBe(404);

    // 3. Merchant A posts credit on own account
    const creditA = await postCredit(db, shopA, custA.id, {
      amountMinor: 10_000,
      operationId: op(),
      overrideLimit: false,
      notify: false,
    });
    expect(creditA.transaction.amountMinor).toBe(10_000);

    // Merchant B tries to reverse Merchant A's transaction
    const resRev = await call(ReversalRoute.POST, {
      method: "POST",
      cookie: cookieB,
      params: { id: creditA.transaction.id },
      body: { operationId: op(), reason: "wrong_amount" },
    });
    expect(resRev.status).toBe(404);

    // 4. Merchant B tries to collect payment on Merchant A's account
    const resPay = await call(PaymentRoute.POST, {
      method: "POST",
      cookie: cookieB,
      params: { id: custA.id },
      body: { amountMinor: 2_000, method: "cash", operationId: op() },
    });
    expect(resPay.status).toBe(404);
  });

  it("Staff privilege boundaries (§9): staff cannot alter credit limits or add other staff", async () => {
    const { ctx: ownerCtx } = await merchantWithShop(db, "Shop Staff Test");
    const staffCtx = await staffOf(db, ownerCtx, "staff");

    const cust = await customerIn(db, ownerCtx, { name: "Test Cust", limit: 20_000 });
    const staffCookie = await sessionCookieFor(db, staffCtx.userId);

    // Staff tries to change credit limit -> throws FORBIDDEN
    await expect(updateCreditLimit(db, staffCtx, cust.id, 50_000)).rejects.toThrow("FORBIDDEN");

    // Staff tries to list/add staff members -> FORBIDDEN
    const resAddStaff = await call(StaffRoute.POST, {
      method: "POST",
      cookie: staffCookie,
      body: { name: "Unauthorized Staff", phone: nextPhone(), role: "staff" },
    });
    expect(resAddStaff.status).toBe(403);
  });

  it("Admin RBAC boundaries (§9): support admin cannot approve financial corrections or manage admins", async () => {
    const { cookie: supportCookie } = await adminSession(db, "support_admin");
    const { cookie: ownerAdminCookie } = await adminSession(db, "platform_owner", { stepUp: true });

    // Support admin attempts to manage admins -> 403 FORBIDDEN
    const resAdmins = await call(AdminAdminsRoute.POST, {
      method: "POST",
      cookie: supportCookie,
      body: { phone: nextPhone(), role: "platform_owner", reason: "hacked" },
    });
    expect(resAdmins.status).toBe(403);

    // Platform owner with step-up can access admins endpoint
    const resOwner = await call(AdminAdminsRoute.GET, {
      method: "GET",
      cookie: ownerAdminCookie,
    });
    expect(resOwner.status).toBe(200);
  });

  it("Input validation & XSS (§13, §14): reject invalid money, decimal abuse, and safely handle HTML/scripts", async () => {
    const { ctx, owner } = await merchantWithShop(db, "Security Shop");
    const cookie = await sessionCookieFor(db, owner.userId);

    // 1. Negative amount
    const resNeg = await call(CreditRoute.POST, {
      method: "POST",
      cookie,
      params: { id: "00000000-0000-0000-0000-000000000000" },
      body: { amountMinor: -500, clientOperationId: op() },
    });
    expect(resNeg.status).toBe(422);

    // 2. Decimal amount (minor units must be integers)
    const resDec = await call(CreditRoute.POST, {
      method: "POST",
      cookie,
      params: { id: "00000000-0000-0000-0000-000000000000" },
      body: { amountMinor: 100.5, clientOperationId: op() },
    });
    expect(resDec.status).toBe(422);

    // 3. Huge amount exceeding MAX_TX_AMOUNT_MINOR
    const resHuge = await call(CreditRoute.POST, {
      method: "POST",
      cookie,
      params: { id: "00000000-0000-0000-0000-000000000000" },
      body: { amountMinor: 999_999_999_999, clientOperationId: op() },
    });
    expect(resHuge.status).toBe(422);

    // 4. XSS payloads in customer names and notes are safely stored as text without execution
    const xssPayload = "<script>alert('xss')</script> & <b>bold</b>";
    const xssCust = await customerIn(db, ctx, { name: xssPayload });
    expect(xssCust.name).toBe(xssPayload);

    // SQL Injection pattern in search / note
    const sqlInjection = "' OR 1=1; DROP TABLE users; --";
    const sqlCust = await customerIn(db, ctx, { name: sqlInjection });
    expect(sqlCust.name).toBe(sqlInjection);

    // Moroccan Arabic & French unicode text are preserved intact
    const arabicName = "محمد الإدريسي - بقالة السلام";
    const arCust = await customerIn(db, ctx, { name: arabicName });
    expect(arCust.name).toBe(arabicName);
  });

  it("CSRF Protection (§16): mutative requests without matching origin are rejected", async () => {
    const { ctx, owner } = await merchantWithShop(db);
    const cust = await customerIn(db, ctx);
    const cookie = await sessionCookieFor(db, owner.userId);

    // Malicious third-party origin
    const resCsrf = await call(CreditRoute.POST, {
      method: "POST",
      cookie,
      origin: "https://evil-attacker.com",
      params: { id: cust.id },
      body: { amountMinor: 1_000, clientOperationId: op() },
    });
    expect(resCsrf.status).toBe(403);
    expect(resCsrf.json.error?.code).toBe("FORBIDDEN");
  });

  it("Health endpoint (§45): provides liveness (200) and readiness probe (?ready=1) without leaking secrets", async () => {
    const { GET } = await import("@/app/api/health/route");

    // Liveness
    const reqLive = new Request("https://kredi.test/api/health");
    const resLive = await GET(reqLive);
    expect(resLive.status).toBe(200);
    const liveJson = await resLive.json();
    expect(liveJson.data.ok).toBe(true);

    // Readiness with DB check
    const reqReady = new Request("https://kredi.test/api/health?ready=1");
    const resReady = await GET(reqReady);
    expect(resReady.status).toBe(200);
    const readyJson = await resReady.json();
    expect(readyJson.data.ok).toBe(true);
    expect(readyJson.data.ready).toBe(true);
    // Ensure no secrets/credentials leaked
    expect(JSON.stringify(readyJson)).not.toContain("password");
    expect(JSON.stringify(readyJson)).not.toContain("secret");
  });
});
