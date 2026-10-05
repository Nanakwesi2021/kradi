import { beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import { auditLogs } from "@/server/db/schema";
import { getAccount, searchAccounts, updateCreditLimit, createCustomer } from "@/server/domain/customers";
import { getTransaction, listShopLedger, postCredit, recordPayment, reverseTransaction } from "@/server/domain/ledger";
import { getMerchantDashboard, getReports } from "@/server/domain/dashboard";
import { addStaff, updateShopSettings } from "@/server/domain/shops";
import { issueCustomerQr, resolveCustomerQr } from "@/server/domain/qr";
import { listMyAccounts, myLedger, openDispute } from "@/server/domain/portal";
import { AppError } from "@/server/errors";
import { actorFor, customerIn, freshDb, merchantWithShop, nextPhone, op, staffOf } from "../helpers";

let db: Db;
beforeEach(async () => {
  db = await freshDb();
});

async function expectCode(p: Promise<unknown>, code: string) {
  await expect(p).rejects.toSatisfy((e: unknown) => e instanceof AppError && e.code === code);
}
const credit = (amountMinor: number) => ({ amountMinor, operationId: op(), overrideLimit: false, notify: false });

describe("tenant isolation: merchant A cannot access merchant B data", () => {
  it("customers, accounts, ledger, transactions, QR and reports stay inside their shop", async () => {
    const a = await merchantWithShop(db, "Hanout A");
    const b = await merchantWithShop(db, "Hanout B");
    const ca = await customerIn(db, a.ctx, { name: "Client de A" });
    const ta = await postCredit(db, a.ctx, ca.id, credit(10_000));

    await expectCode(getAccount(db, b.ctx, ca.id), "NOT_FOUND");
    await expectCode(postCredit(db, b.ctx, ca.id, credit(100)), "NOT_FOUND");
    await expectCode(recordPayment(db, b.ctx, ca.id, { amountMinor: 100, method: "cash", operationId: op(), notify: false }), "NOT_FOUND");
    await expectCode(reverseTransaction(db, b.ctx, ta.transaction.id, { reason: "duplicate", operationId: op() }), "NOT_FOUND");
    await expectCode(getTransaction(db, b.ctx.shop.id, ta.transaction.id), "NOT_FOUND");
    await expectCode(updateCreditLimit(db, b.ctx, ca.id, 1), "NOT_FOUND");

    expect((await searchAccounts(db, b.ctx, { q: "Client" })).items).toHaveLength(0);
    expect((await searchAccounts(db, b.ctx, { filter: "all" })).items).toHaveLength(0);
    expect((await listShopLedger(db, b.ctx.shop.id)).items).toHaveLength(0);
    const dash = await getMerchantDashboard(db, b.ctx);
    expect(dash.outstandingMinor).toBe(0);
    expect(dash.recent).toHaveLength(0);
    expect((await getReports(db, b.ctx, "30d")).creditMinor).toBe(0);

    // A's ledger is untouched by every attempt above.
    expect((await getAccount(db, a.ctx, ca.id)).balanceMinor).toBe(10_000);
  });

  it("the same person can be a customer of two shops without either shop seeing the other's name or balance", async () => {
    const a = await merchantWithShop(db, "Hanout A");
    const b = await merchantWithShop(db, "Hanout B");
    const phone = nextPhone();
    const ca = await customerIn(db, a.ctx, { name: "Hassan", phone });
    const cb = await customerIn(db, b.ctx, { name: "Si Hassan", phone });
    await postCredit(db, a.ctx, ca.id, credit(5_000));
    expect((await getAccount(db, b.ctx, cb.id)).balanceMinor).toBe(0);
    expect((await getAccount(db, b.ctx, cb.id)).name).toBe("Si Hassan");
  });

  it("a customer QR only resolves in the shop that owns the account", async () => {
    const a = await merchantWithShop(db, "Hanout A");
    const b = await merchantWithShop(db, "Hanout B");
    const phone = nextPhone();
    const ca = await customerIn(db, a.ctx, { phone });
    const customer = await actorFor(db, phone);
    const qr = await issueCustomerQr(db, customer, ca.id);
    expect(qr.payload).not.toContain(phone.slice(4));
    expect(qr.payload).not.toContain(ca.id);
    await expectCode(resolveCustomerQr(db, b.ctx, qr.payload), "QR_INVALID");
    expect((await resolveCustomerQr(db, a.ctx, qr.payload)).id).toBe(ca.id);
    await expectCode(resolveCustomerQr(db, a.ctx, "kredi:c:not-a-real-token-at-all"), "QR_INVALID");
  });
});

describe("roles: staff cannot perform owner-only actions", () => {
  it("staff can sell on credit and collect, but cannot correct, change limits, manage staff or settings", async () => {
    const { ctx } = await merchantWithShop(db);
    const staff = await staffOf(db, ctx, "staff");
    const c = await customerIn(db, ctx);
    const t = await postCredit(db, staff, c.id, credit(2_800));
    expect(t.account.balanceMinor).toBe(2_800);

    await expectCode(reverseTransaction(db, staff, t.transaction.id, { reason: "duplicate", operationId: op() }), "FORBIDDEN");
    await expectCode(updateCreditLimit(db, staff, c.id, 100_000), "FORBIDDEN");
    await expectCode(addStaff(db, staff, { name: "Intrus", phone: nextPhone(), role: "manager" }), "FORBIDDEN");
    await expectCode(updateShopSettings(db, staff, { notifyCustomers: false }), "FORBIDDEN");
    // Staff may create customers, but only with the shop's default limit.
    await expectCode(createCustomer(db, staff, { name: "Grand Client", phone: nextPhone(), creditLimitMinor: 999_999, notify: false }), "FORBIDDEN");

    const denied = await db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.action, "authz.denied"), eq(auditLogs.actorUserId, staff.userId)));
    expect(denied.length).toBeGreaterThanOrEqual(5);
  });

  it("staff do not see shop-wide totals", async () => {
    const { ctx } = await merchantWithShop(db);
    const staff = await staffOf(db, ctx, "staff");
    const dash = await getMerchantDashboard(db, staff);
    expect(dash.showTotals).toBe(false);
    expect(dash.outstandingMinor).toBeNull();
  });

  it("a manager can correct but cannot manage staff", async () => {
    const { ctx } = await merchantWithShop(db);
    const manager = await staffOf(db, ctx, "manager");
    const c = await customerIn(db, ctx);
    const t = await postCredit(db, ctx, c.id, credit(2_800));
    await reverseTransaction(db, manager, t.transaction.id, { reason: "duplicate", operationId: op() });
    await expectCode(addStaff(db, manager, { name: "X", phone: nextPhone(), role: "staff" }), "FORBIDDEN");
  });
});

describe("customer portal", () => {
  it("a customer sees only their own accounts and can never reach someone else's ledger", async () => {
    const { ctx } = await merchantWithShop(db);
    const phone = nextPhone();
    const mine = await customerIn(db, ctx, { phone });
    const other = await customerIn(db, ctx);
    const t = await postCredit(db, ctx, mine.id, credit(2_800));
    const me = await actorFor(db, phone);

    const accounts = await listMyAccounts(db, me);
    expect(accounts.map((a) => a.id)).toEqual([mine.id]);
    expect((await myLedger(db, me, mine.id)).items).toHaveLength(1);
    await expectCode(myLedger(db, me, other.id), "NOT_FOUND");
    await expectCode(issueCustomerQr(db, me, other.id), "NOT_FOUND");

    const d = await openDispute(db, me, mine.id, t.transaction.id, { reason: "wrong_amount", comment: "C'était 18" });
    expect(d.id).toBeTruthy();
    // Disputing changes nothing financially.
    expect((await getAccount(db, ctx, mine.id)).balanceMinor).toBe(2_800);
  });
});
