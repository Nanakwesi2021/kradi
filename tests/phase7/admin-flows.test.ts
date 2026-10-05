import { beforeEach, describe, expect, it } from "vitest";
import { and, desc, eq, sql } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import { adminApprovals, auditLogs, customerAccounts, devOutbox, ledgerTransactions, merchants, sessions, syncOperations } from "@/server/db/schema";
import { POST as stepUpRequest } from "@/app/api/admin/step-up/request/route";
import { POST as stepUp } from "@/app/api/admin/step-up/route";
import { POST as merchantStatus } from "@/app/api/admin/merchants/[id]/status/route";
import { GET as merchantsGet } from "@/app/api/admin/merchants/route";
import { GET as merchantGet } from "@/app/api/admin/merchants/[id]/route";
import { GET as meGet } from "@/app/api/admin/me/route";
import { POST as syncRoute } from "@/app/api/sync/route";
import { POST as syncStatusRoute } from "@/app/api/sync/status/route";
import { POST as creditRoute } from "@/app/api/accounts/[id]/credit/route";
import { POST as paymentRoute } from "@/app/api/accounts/[id]/payment/route";
import { POST as adminSyncRetry } from "@/app/api/admin/sync/[id]/retry/route";
import { POST as staffStatus } from "@/app/api/admin/staff/[id]/status/route";
import { POST as corrRequest } from "@/app/api/admin/transactions/[ref]/corrections/route";
import { POST as corrApprove } from "@/app/api/admin/corrections/[id]/approve/route";
import { ledgerSum } from "@/server/domain/ledger";
import { adminSession, call, freshDb, nextPhone, op, sessionCookieFor } from "../helpers";
import { admin, platform } from "./world";

let db: Db;
let w: Awaited<ReturnType<typeof platform>>;
beforeEach(async () => {
  db = await freshDb();
  w = await platform(db);
});
type H = Parameters<typeof call>[0];
const h = (x: unknown) => x as H;

describe("admin authentication and session (§54–55)", () => {
  it("admin login gives a 12 h session; an older admin session is refused", async () => {
    const { POST: requestOtp } = await import("@/app/api/auth/request-otp/route");
    const { POST: verifyOtp } = await import("@/app/api/auth/verify-otp/route");
    const { cookie, actor } = await admin(db, "support_admin");
    // Real login of an admin user through the OTP flow.
    await call(h(requestOtp), { body: { phone: actor.phone } });
    const [otp] = await db.select().from(devOutbox).where(eq(devOutbox.recipientPhone, actor.phone)).orderBy(desc(devOutbox.createdAt)).limit(1);
    const login = await call(h(verifyOtp), { body: { phone: actor.phone, code: /(\d{6})/.exec(otp!.body)![1] } });
    expect(login.status).toBe(200);
    const [s] = await db.select().from(sessions).where(eq(sessions.userId, actor.userId)).orderBy(desc(sessions.createdAt)).limit(1);
    expect(s!.expiresAt.getTime() - s!.createdAt.getTime()).toBeLessThanOrEqual(12 * 3_600_000 + 1_000);
    expect(s!.reauthenticatedAt).not.toBeNull();
    expect((await call(h(meGet), { method: "GET", cookie })).json.data).toMatchObject({ role: "support_admin" });
    const old = await adminSession(db, "support_admin", { createdAt: new Date(Date.now() - 13 * 3_600_000) });
    const r = await call(h(meGet), { method: "GET", cookie: old.cookie });
    expect([r.status, r.json.error?.code]).toEqual([401, "SESSION_EXPIRED"]);
  });

  it("high-risk actions need a fresh step-up; a wrong code is refused and audited; the right one unlocks for 10 min", async () => {
    const { cookie, actor } = await admin(db, "platform_admin", false);
    const body = { status: "suspended", reason: "Repeated reconciliation issues", confirm: true };
    const first = await call(h(merchantStatus), { cookie, params: { id: w.merchantId }, body });
    expect([first.status, first.json.error?.code]).toEqual([403, "REAUTH_REQUIRED"]);
    await call(h(stepUpRequest), { cookie, body: {} });
    const [otp] = await db.select().from(devOutbox).where(eq(devOutbox.recipientPhone, actor.phone)).orderBy(desc(devOutbox.createdAt)).limit(1);
    const code = /(\d{6})/.exec(otp!.body)![1]!;
    const bad = await call(h(stepUp), { cookie, body: { code: code === "000000" ? "111111" : "000000" } });
    expect(bad.json.error?.code).toBe("OTP_INVALID");
    expect((await call(h(stepUp), { cookie, body: { code } })).status).toBe(200);
    const ok = await call(h(merchantStatus), { cookie, params: { id: w.merchantId }, body });
    expect(ok.status).toBe(200);
    const actions = (await db.select().from(auditLogs).where(eq(auditLogs.actorUserId, actor.userId))).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(["admin.denied", "admin.step_up_failed", "admin.step_up", "admin.merchant_status_changed"]));
  });

  it("MFA beyond the phone OTP is not available: step-up re-proves the same factor (documented, not claimed as MFA)", async () => {
    // Guard against claiming a second factor that does not exist.
    const rbac = await import("@/server/admin/rbac");
    expect(Object.keys(rbac)).not.toContain("TOTP");
  });
});

describe("merchant management (§9–15)", () => {
  it("server-side search by name, shop, phone and reference; one page with a cursor; phones masked", async () => {
    const { cookie } = await admin(db, "support_admin");
    const byName = (await call(h(merchantsGet), { method: "GET", cookie, path: "/api/admin/merchants?q=atlas" })).json.data as { items: { id: string; ownerPhone: string; reference: string }[] };
    expect(byName.items.map((m) => m.id)).toEqual([w.merchantId]);
    expect(byName.items[0]!.ownerPhone).toMatch(/•/);
    const byRef = (await call(h(merchantsGet), { method: "GET", cookie, path: `/api/admin/merchants?q=${byName.items[0]!.reference}` })).json.data as { items: { id: string }[] };
    expect(byRef.items.map((m) => m.id)).toEqual([w.merchantId]);
    const byPhone = (await call(h(merchantsGet), { method: "GET", cookie, path: `/api/admin/merchants?q=${encodeURIComponent(w.shop.owner.phone)}` })).json.data as { items: { id: string }[] };
    expect(byPhone.items.map((m) => m.id)).toEqual([w.merchantId]);
    const detail = (await call(h(merchantGet), { method: "GET", cookie, params: { id: w.merchantId } })).json.data as { figures: { outstandingMinor: number; customers: number }; subscription: null; security: unknown };
    expect(detail.figures).toMatchObject({ outstandingMinor: 25_000, customers: 1 });
    expect(detail.subscription).toBeNull();
    expect(detail.security).toBeNull(); // support admins do not see security events
  });

  it("suspension needs reason and confirmation; it stops the merchant app, payments and sync; queued offline work is refused, KEPT and retried after reactivation with the same key", async () => {
    const { cookie } = await admin(db, "platform_admin");
    const owner = await sessionCookieFor(db, w.shop.ctx.userId);
    const noReason = await call(h(merchantStatus), { cookie, params: { id: w.merchantId }, body: { status: "suspended", reason: "", confirm: true } });
    expect(noReason.json.error?.code).toBe("VALIDATION");
    const noConfirm = await call(h(merchantStatus), { cookie, params: { id: w.merchantId }, body: { status: "suspended", reason: "Fraud investigation opened", confirm: false } });
    expect(noConfirm.json.error?.code).toBe("VALIDATION");
    expect((await call(h(merchantStatus), { cookie, params: { id: w.merchantId }, body: { status: "suspended", reason: "Fraud investigation opened", confirm: true } })).status).toBe(200);

    // Online: refused.
    const credit = await call(h(creditRoute), { cookie: owner, params: { id: w.c.id }, body: { amountMinor: 1_000, operationId: op(), notify: false } });
    expect([credit.status, credit.json.error?.details?.reason]).toEqual([403, "shop_suspended"]);
    // A device that was offline during the suspension syncs now: refused per operation, recorded with its payload.
    const offlineOp = op();
    const sync = await call(h(syncRoute), { cookie: owner, body: { protocol: 2, operations: [{ kind: "credit", accountId: w.c.id, body: { amountMinor: 3_000, operationId: offlineOp, notify: false } }] } });
    expect((sync.json.data as { results: { status: string; code: string }[] }).results[0]).toMatchObject({ status: "rejected", code: "FORBIDDEN" });
    const [rec] = await db.select().from(syncOperations).where(eq(syncOperations.operationId, offlineOp));
    expect([rec!.status, rec!.payload === null]).toEqual(["rejected", false]);
    expect(await ledgerSum(db, w.c.id)).toBe(25_000);

    // Admin retry while still suspended: refused again (current authorization), counted.
    const r1 = await call(h(adminSyncRetry), { cookie, params: { id: rec!.id }, body: { reason: "Check after review" } });
    expect((r1.json.data as { outcome: string }).outcome).toBe("rejected");
    // Reactivate (step-up session), then retry: applied once with the device's key.
    expect((await call(h(merchantStatus), { cookie, params: { id: w.merchantId }, body: { status: "active", reason: "Investigation closed, no fraud", confirm: true } })).status).toBe(200);
    const r2 = await call(h(adminSyncRetry), { cookie, params: { id: rec!.id }, body: { reason: "Merchant reactivated" } });
    expect((r2.json.data as { outcome: string; attempt: number })).toMatchObject({ outcome: "applied", attempt: 2 });
    const posted = await db.select().from(ledgerTransactions).where(eq(ledgerTransactions.clientOperationId, offlineOp));
    expect(posted).toHaveLength(1);
    // The device learns it, and resending gives the same posting back.
    const st = (await call(h(syncStatusRoute), { cookie: owner, body: { operationIds: [offlineOp] } })).json.data as { items: { status: string }[] };
    expect(st.items[0]!.status).toBe("applied");
    const resend = await call(h(syncRoute), { cookie: owner, body: { protocol: 2, operations: [{ kind: "credit", accountId: w.c.id, body: { amountMinor: 3_000, operationId: offlineOp, notify: false } }] } });
    expect((resend.json.data as { results: { status: string }[] }).results[0]!.status).toBe("replayed");
    expect(await db.select().from(ledgerTransactions).where(eq(ledgerTransactions.clientOperationId, offlineOp))).toHaveLength(1);
    const audit = await db.select().from(auditLogs).where(eq(auditLogs.action, "admin.merchant_status_changed"));
    expect(audit.map((a) => (a.metadata as { from: string; to: string; reason: string; role: string }))).toEqual([
      expect.objectContaining({ from: "active", to: "suspended", reason: "Fraud investigation opened", role: "platform_admin" }),
      expect.objectContaining({ from: "suspended", to: "active", reason: "Investigation closed, no fraud" }),
    ]);
  });

  it("restricted: payments still accepted, new credit refused; final states cannot be reversed; invalid transitions refused", async () => {
    const { cookie } = await admin(db, "platform_owner");
    const owner = await sessionCookieFor(db, w.shop.ctx.userId);
    expect((await call(h(merchantStatus), { cookie, params: { id: w.merchantId }, body: { status: "restricted", reason: "Unpaid invoices review", confirm: true } })).status).toBe(200);
    const pay = await call(h(paymentRoute), { cookie: owner, params: { id: w.c.id }, body: { amountMinor: 5_000, method: "cash", operationId: op(), notify: false } });
    expect(pay.status).toBe(200);
    const credit = await call(h(creditRoute), { cookie: owner, params: { id: w.c.id }, body: { amountMinor: 1_000, operationId: op(), notify: false } });
    expect(credit.json.error?.details?.reason).toBe("merchant_restricted");
    expect((await call(h(merchantStatus), { cookie, params: { id: w.merchantId }, body: { status: "deactivated", reason: "Merchant asked to close", confirm: true } })).status).toBe(200);
    const back = await call(h(merchantStatus), { cookie, params: { id: w.merchantId }, body: { status: "active", reason: "Trying to undo closure", confirm: true } });
    expect([back.status, back.json.error?.details?.reason]).toEqual([409, "transition"]);
    // Deactivation signed the merchant's people out.
    expect(await db.select().from(sessions).where(and(eq(sessions.userId, w.shop.ctx.userId), sql`${sessions.revokedAt} is null`))).toHaveLength(0);
    const [m] = await db.select().from(merchants).where(eq(merchants.id, w.merchantId));
    expect([m!.status, m!.statusReason]).toEqual(["deactivated", "Merchant asked to close"]);
  });
});

describe("staff management (§17)", () => {
  it("disabling a staff member signs them out and their sync is refused; the owner cannot be disabled this way", async () => {
    const { cookie } = await admin(db, "security_admin");
    const staffCookie = await sessionCookieFor(db, w.staff.userId);
    expect((await call(h(staffStatus), { cookie, params: { id: w.staffId }, body: { status: "suspended", reason: "Lost phone reported", confirm: true } })).status).toBe(200);
    const r = await call(h(syncRoute), { cookie: staffCookie, body: { operations: [{ kind: "credit", accountId: w.c.id, body: { amountMinor: 100, operationId: op() } }] } });
    expect(r.status).toBe(401); // session revoked
    const [ownerRow] = await db.query.staffMembers.findMany({ where: (s, { eq: e }) => e(s.userId, w.shop.ctx.userId) });
    const o = await call(h(staffStatus), { cookie, params: { id: ownerRow!.id }, body: { status: "suspended", reason: "Should not work", confirm: true } });
    expect(o.json.error?.details?.reason).toBe("owner_use_merchant_status");
  });
});

describe("financial corrections: two people, compensating entry, nothing edited (§22–23, §67, §80)", () => {
  it("request → self-approval refused → second finance admin approves → reversal posted via the ledger (admin_correction); original row untouched", async () => {
    const a = await admin(db, "finance_admin");
    const b = await admin(db, "finance_admin");
    const before = (await db.select().from(ledgerTransactions).where(eq(ledgerTransactions.id, w.t.transaction.id)))[0]!;
    const req = await call(h(corrRequest), { cookie: a.cookie, params: { ref: w.t.transaction.id }, body: { kind: "wrong_amount", replacementAmountMinor: 20_000, reason: "Customer receipt shows 200 MAD" } });
    expect(req.status).toBe(200);
    const approvalId = (req.json.data as { id: string }).id;
    const dup = await call(h(corrRequest), { cookie: b.cookie, params: { ref: w.t.transaction.id }, body: { kind: "duplicate", reason: "Second request for same tx" } });
    expect(dup.json.error?.details?.reason).toBe("correction_pending");
    const self = await call(h(corrApprove), { cookie: a.cookie, params: { id: approvalId }, body: {} });
    expect([self.status, self.json.error?.details?.reason]).toEqual([403, "self_approval"]);
    expect(await ledgerSum(db, w.c.id)).toBe(25_000); // nothing happened yet
    const ok = await call(h(corrApprove), { cookie: b.cookie, params: { id: approvalId }, body: { note: "Checked the paper receipt" } });
    expect(ok.status).toBe(200);
    const rows = await db.select().from(ledgerTransactions).where(eq(ledgerTransactions.accountId, w.c.id));
    expect(rows.map((r) => [r.type, r.source]).sort()).toEqual([["credit", "admin_correction"], ["credit", "merchant_app"], ["reversal", "admin_correction"]].sort());
    const after = rows.find((r) => r.id === w.t.transaction.id)!;
    expect(after).toEqual(before); // the original is immutable
    const [acc] = await db.select().from(customerAccounts).where(eq(customerAccounts.id, w.c.id));
    expect([acc!.balanceMinor, await ledgerSum(db, w.c.id)]).toEqual([20_000, 20_000]);
    const [appr] = await db.select().from(adminApprovals).where(eq(adminApprovals.id, approvalId));
    expect([appr!.status, appr!.requestedBy === appr!.decidedBy]).toEqual(["executed", false]);
    // Approving again cannot post twice.
    expect((await call(h(corrApprove), { cookie: b.cookie, params: { id: approvalId }, body: {} })).status).toBe(409);
  });

  it("the database itself refuses edits to ledger and audit rows and a self-decided approval", async () => {
    await expect(db.execute(sql`update ledger_transactions set amount_minor = 1 where id = ${w.t.transaction.id}`)).rejects.toThrow();
    await expect(db.execute(sql`delete from ledger_transactions where id = ${w.t.transaction.id}`)).rejects.toThrow();
    await expect(db.execute(sql`update audit_logs set action = 'x'`)).rejects.toThrow();
    await expect(db.execute(sql`delete from audit_logs`)).rejects.toThrow();
    const a = await admin(db, "finance_admin");
    await expect(
      db.insert(adminApprovals).values({ kind: "transaction_correction", targetId: w.t.transaction.id, payload: {}, reason: "x", requestedBy: a.actor.userId, decidedBy: a.actor.userId, expiresAt: new Date() }),
    ).rejects.toThrow();
  });

  it("no admin code path writes balances or updates/deletes ledger rows (source scan)", async () => {
    const { readFileSync, readdirSync } = await import("node:fs");
    const files = readdirSync("src/server/admin").map((f) => `src/server/admin/${f}`).concat(["src/server/reporting/index.ts"]);
    const hits = files.filter((f) => /(update|delete)\((ledgerTransactions|customerAccounts|auditLogs)\)|\.set\(\{[^)]*balance|(update|delete from)\s+(ledger_transactions|customer_accounts|audit_logs)/i.test(readFileSync(f, "utf8")));
    expect(hits).toEqual([]);
  });

  it("a staff phone used as an admin never makes them an admin: roles come only from platform_admins", async () => {
    const cookie = await sessionCookieFor(db, w.staff.userId);
    const r = await call(h(meGet), { method: "GET", cookie });
    expect([r.status, r.json.error?.details?.reason]).toEqual([403, "admin_only"]);
    expect(nextPhone()).toMatch(/^\+2126/);
  });
});
