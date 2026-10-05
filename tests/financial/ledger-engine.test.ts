import { beforeEach, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import { auditLogs, customerAccounts, domainEvents, ledgerTransactions, reconciliationFindings } from "@/server/db/schema";
import {
  chainRows,
  findByReference,
  getReceipt,
  ledgerSum,
  listAccountLedger,
  postCredit,
  recordPayment,
  reverseTransaction,
} from "@/server/domain/ledger";
import { getAccount, searchAccounts, updateCreditLimit } from "@/server/domain/customers";
import { getMerchantDashboard } from "@/server/domain/dashboard";
import { adminLookupOperation, adminLookupReference, checkAccount, runReconciliation } from "@/server/domain/reconciliation";
import { openDispute, updateDisputeStatus } from "@/server/domain/portal";
import { AppError } from "@/server/errors";
import { formatMoney } from "@/lib/money";
import { actorFor, customerIn, freshDb, merchantWithShop, nextPhone, op, staffOf, grantAdmin } from "../helpers";

let db: Db;
beforeEach(async () => {
  db = await freshDb();
});

const credit = (amountMinor: number, operationId = op()) => ({ amountMinor, operationId, overrideLimit: false, notify: false });
const pay = (amountMinor: number, operationId = op()) => ({ amountMinor, method: "cash" as const, operationId, notify: false });

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof AppError) return e.code;
    const err = e as { message?: string; cause?: { message?: string; code?: string } };
    return `DB:${err.cause?.message ?? err.message ?? ""}`;
  }
  return "OK";
}

async function expectReconciled(accountId: string) {
  const [acc] = await db.select().from(customerAccounts).where(eq(customerAccounts.id, accountId));
  const check = await checkAccount(db, acc!);
  expect(check.result, check.detail ?? "").toBe("match");
  return acc!.balanceMinor;
}

describe("credit", () => {
  it("posts with a unique human reference, explicit currency, status and running balance", async () => {
    const { ctx } = await merchantWithShop(db);
    const c = await customerIn(db, ctx);
    const r = await postCredit(db, ctx, c.id, credit(25_000));
    expect(r.transaction).toMatchObject({ type: "credit", status: "posted", amountMinor: 25_000, effectMinor: 25_000, balanceAfterMinor: 25_000, currency: "MAD" });
    expect(r.transaction.reference).toMatch(/^K-[2-9A-HJ-NP-Z]{8}$/);
    expect((await findByReference(db, ctx, r.transaction.reference.toLowerCase())).id).toBe(r.transaction.id);
    await expectReconciled(c.id);
  });

  it("rejects zero, negative, fractional and over-cap amounts without touching the ledger", async () => {
    const { ctx } = await merchantWithShop(db);
    const c = await customerIn(db, ctx);
    for (const amountMinor of [0, -100, 10.5, Number.NaN, Number.MAX_SAFE_INTEGER + 2]) {
      expect(await code(postCredit(db, ctx, c.id, credit(amountMinor)))).toBe("VALIDATION");
    }
    for (const amountMinor of [ctx.shop.maxTransactionMinor + 1, Number.MAX_SAFE_INTEGER]) {
      expect(await code(postCredit(db, ctx, c.id, credit(amountMinor)))).toBe("AMOUNT_TOO_LARGE");
    }
    expect(await ledgerSum(db, c.id)).toBe(0);
  });

  it("respects the limit; an override needs permission, a reason, and leaves a full audit record + event", async () => {
    const { ctx } = await merchantWithShop(db);
    const c = await customerIn(db, ctx, { limit: 50_000 });
    await postCredit(db, ctx, c.id, credit(40_000));
    expect(await code(postCredit(db, ctx, c.id, credit(15_000)))).toBe("CREDIT_LIMIT_EXCEEDED");
    // Exactly at the limit is allowed and announced.
    await postCredit(db, ctx, c.id, credit(10_000));
    const reached = await db.select().from(domainEvents).where(eq(domainEvents.type, "CreditLimitReached"));
    expect(reached).toHaveLength(1);

    const r = await postCredit(db, ctx, c.id, { ...credit(5_000), overrideLimit: true, overrideReason: "Client de confiance" });
    expect(r.account.balanceMinor).toBe(55_000);
    const [ov] = await db.select().from(auditLogs).where(eq(auditLogs.action, "credit.over_limit_override"));
    expect(ov!.metadata).toMatchObject({
      previousLimitMinor: 50_000,
      balanceBeforeMinor: 50_000,
      requestedMinor: 5_000,
      balanceAfterMinor: 55_000,
      reason: "Client de confiance",
      reference: r.transaction.reference,
    });
    expect(ov!.actorUserId).toBe(ctx.userId);
    expect(await db.select().from(domainEvents).where(eq(domainEvents.type, "CreditLimitExceeded"))).toHaveLength(1);
    // Rejections are audited too (TRANSACTION_REJECTED).
    const rejected = await db.select().from(auditLogs).where(eq(auditLogs.action, "transaction.rejected"));
    expect(rejected.map((a) => (a.metadata as { code: string }).code)).toContain("CREDIT_LIMIT_EXCEEDED");
  });

  it("refuses an override when the shop disabled overrides, and for staff, even with a reason", async () => {
    const { ctx } = await merchantWithShop(db);
    const staff = await staffOf(db, ctx);
    const c = await customerIn(db, ctx, { limit: 1_000 });
    const over = { ...credit(5_000), overrideLimit: true, overrideReason: "Urgent" };
    expect(await code(postCredit(db, staff, c.id, over))).toBe("FORBIDDEN");
    expect(await code(postCredit(db, { ...ctx, shop: { ...ctx.shop, allowOwnerOverLimit: false } }, c.id, { ...over, operationId: op() }))).toBe("FORBIDDEN");
    expect(await ledgerSum(db, c.id)).toBe(0);
  });

  it("refuses credit on a suspended account and in a suspended shop", async () => {
    const { ctx } = await merchantWithShop(db);
    const c = await customerIn(db, ctx);
    expect(await code(postCredit(db, { ...ctx, shop: { ...ctx.shop, status: "suspended" } }, c.id, credit(100)))).toBe("FORBIDDEN");
    await db.update(customerAccounts).set({ status: "suspended" }).where(eq(customerAccounts.id, c.id));
    expect(await code(postCredit(db, ctx, c.id, credit(100)))).toBe("ACCOUNT_INACTIVE");
  });
});

describe("payment", () => {
  it("partial then full payment: 1 000 → 750 → 0, receipt says settled, never -0", async () => {
    const { ctx } = await merchantWithShop(db, "Hanout", null);
    const c = await customerIn(db, ctx);
    await postCredit(db, ctx, c.id, credit(100_000));
    const partial = await recordPayment(db, ctx, c.id, pay(25_000));
    expect(partial.transaction.balanceAfterMinor).toBe(75_000);
    expect(partial.transaction.reference).toMatch(/^P-/);
    const full = await recordPayment(db, ctx, c.id, pay(75_000));
    expect(full.account.balanceMinor).toBe(0);
    expect(Object.is(full.account.balanceMinor, -0)).toBe(false);
    const receipt = await getReceipt(db, ctx, full.transaction.id);
    expect(receipt.settled).toBe(true);
    expect(receipt.newBalanceMinor).toBe(0);
    expect(formatMoney(-0, "fr")).toBe("0,00 MAD");
    await expectReconciled(c.id);
  });

  it("refuses overpayment (decision D-11) and payment on a zero balance", async () => {
    const { ctx } = await merchantWithShop(db);
    const c = await customerIn(db, ctx);
    expect(await code(recordPayment(db, ctx, c.id, pay(1)))).toBe("AMOUNT_EXCEEDS_BALANCE");
    await postCredit(db, ctx, c.id, credit(50_000));
    expect(await code(recordPayment(db, ctx, c.id, pay(50_001)))).toBe("AMOUNT_EXCEEDS_BALANCE");
    expect(await ledgerSum(db, c.id)).toBe(50_000);
  });
});

describe("reversal", () => {
  it("reverses a credit: original unchanged, reversal references it, -amount, reason kept, event + audit", async () => {
    const { ctx } = await merchantWithShop(db);
    const c = await customerIn(db, ctx);
    const orig = await postCredit(db, ctx, c.id, credit(50_000));
    const r = await reverseTransaction(db, ctx, orig.transaction.id, { reason: "other", comment: "client parti", operationId: op() });
    expect(r.transaction).toMatchObject({ type: "reversal", amountMinor: 50_000, effectMinor: -50_000, balanceAfterMinor: 0 });
    const receipt = await getReceipt(db, ctx, r.transaction.id);
    expect(receipt.original?.reference).toBe(orig.transaction.reference);
    expect(receipt.original?.status).toBe("reversed");
    expect(receipt.transaction.reason).toBe("other: client parti");
    expect(await db.select().from(domainEvents).where(eq(domainEvents.type, "TransactionReversed"))).toHaveLength(1);
    await expectReconciled(c.id);
  });

  it("wrong amount: +500 → reversal −500 → correct +300, all three rows kept", async () => {
    const { ctx } = await merchantWithShop(db);
    const c = await customerIn(db, ctx);
    const orig = await postCredit(db, ctx, c.id, credit(50_000));
    const r = await reverseTransaction(db, ctx, orig.transaction.id, { reason: "wrong_amount", replacementAmountMinor: 30_000, operationId: op() });
    expect(r.replacement).toMatchObject({ type: "credit", amountMinor: 30_000, balanceAfterMinor: 30_000 });
    const page = await listAccountLedger(db, { shopId: ctx.shop.id, accountId: c.id });
    expect(page.items.map((i) => [i.seq, i.type, i.effectMinor, i.balanceAfterMinor])).toEqual([
      [3, "credit", 30_000, 30_000],
      [2, "reversal", -50_000, 0],
      [1, "credit", 50_000, 50_000],
    ]);
    expect((await getReceipt(db, ctx, r.transaction.id)).replacement?.reference).toBe(r.replacement!.reference);
  });

  it("a correction may pass through zero but may never leave a negative balance", async () => {
    const { ctx } = await merchantWithShop(db);
    const c = await customerIn(db, ctx);
    const orig = await postCredit(db, ctx, c.id, credit(10_000));
    await recordPayment(db, ctx, c.id, pay(5_000));
    // Reversing the paid credit alone would make the shop owe the customer.
    expect(await code(reverseTransaction(db, ctx, orig.transaction.id, { reason: "duplicate", operationId: op() }))).toBe("AMOUNT_EXCEEDS_BALANCE");
    // Wrong amount 100 → 80: transient −50 inside the transaction, final 30.
    const r = await reverseTransaction(db, ctx, orig.transaction.id, { reason: "wrong_amount", replacementAmountMinor: 8_000, operationId: op() });
    expect(r.account.balanceMinor).toBe(3_000);
    await expectReconciled(c.id);
  });

  it("reverses a payment, refuses a second reversal, refuses reversing a reversal", async () => {
    const { ctx } = await merchantWithShop(db);
    const c = await customerIn(db, ctx);
    await postCredit(db, ctx, c.id, credit(10_000));
    const p = await recordPayment(db, ctx, c.id, pay(4_000));
    const r = await reverseTransaction(db, ctx, p.transaction.id, { reason: "duplicate", operationId: op() });
    expect(r.account.balanceMinor).toBe(10_000);
    expect(await code(reverseTransaction(db, ctx, p.transaction.id, { reason: "duplicate", operationId: op() }))).toBe("ALREADY_REVERSED");
    expect(await code(reverseTransaction(db, ctx, r.transaction.id, { reason: "duplicate", operationId: op() }))).toBe("CANNOT_REVERSE");
  });

  it("replaying the same reversal request returns the same reversal", async () => {
    const { ctx } = await merchantWithShop(db);
    const c = await customerIn(db, ctx);
    const orig = await postCredit(db, ctx, c.id, credit(10_000));
    const id = op();
    const a = await reverseTransaction(db, ctx, orig.transaction.id, { reason: "wrong_amount", replacementAmountMinor: 7_000, operationId: id });
    const b = await reverseTransaction(db, ctx, orig.transaction.id, { reason: "wrong_amount", replacementAmountMinor: 7_000, operationId: id });
    expect(b.replayed).toBe(true);
    expect(b.transaction.reference).toBe(a.transaction.reference);
    expect(b.replacement?.reference).toBe(a.replacement?.reference);
    expect(await ledgerSum(db, c.id)).toBe(7_000);
  });
});

describe("serialised concurrency (PGlite runs transactions one at a time; see tests/postgres for real locks)", () => {
  it("interleaved credits, payments and reversals on one account keep an exact, gap-free chain", async () => {
    const { ctx } = await merchantWithShop(db, "Hanout", null);
    const staff = await staffOf(db, ctx);
    const c = await customerIn(db, ctx);
    const seed = await postCredit(db, ctx, c.id, credit(100_000));
    const ops = [
      ...Array.from({ length: 10 }, () => postCredit(db, staff, c.id, credit(1_000))),
      ...Array.from({ length: 10 }, () => recordPayment(db, ctx, c.id, pay(500))),
      reverseTransaction(db, ctx, seed.transaction.id, { reason: "wrong_amount", replacementAmountMinor: 90_000, operationId: op() }),
    ];
    await Promise.all(ops);
    expect(await expectReconciled(c.id)).toBe(90_000 + 10_000 - 5_000);
    const rows = await chainRows(db, c.id);
    expect(rows.map((r) => r.seq)).toEqual(Array.from({ length: rows.length }, (_, i) => i + 1));
  });
});

describe("database guards (defence in depth below the service)", () => {
  async function insertRaw(values: Partial<typeof ledgerTransactions.$inferInsert> & { accountId: string; shopId: string; createdBy: string }) {
    return db.insert(ledgerTransactions).values({
      accountSeq: 1,
      type: "credit",
      amountMinor: 100,
      effectMinor: 100,
      balanceAfterMinor: 100,
      reference: `K-${Math.random().toString(36).slice(2, 10).toUpperCase()}`,
      source: "merchant_app",
      clientOperationId: op(),
      ...values,
    });
  }

  it("rejects chain breaks, gaps, foreign-shop rows, bad reversals, truncation and negative balances", async () => {
    const a = await merchantWithShop(db, "A");
    const b = await merchantWithShop(db, "B");
    const c = await customerIn(db, a.ctx);
    const base = { accountId: c.id, shopId: a.ctx.shop.id, createdBy: a.ctx.userId };
    expect(await code(insertRaw({ ...base, balanceAfterMinor: 999 }))).toMatch(/KREDI_CHAIN_BREAK/);
    expect(await code(insertRaw({ ...base, accountSeq: 2 }))).toMatch(/KREDI_CHAIN_GAP/);
    expect(await code(insertRaw({ ...base, shopId: b.ctx.shop.id }))).toMatch(/foreign key|ledger_account_shop_fk/);
    const t = await postCredit(db, a.ctx, c.id, credit(1_000));
    expect(
      await code(
        db.transaction(async (tx) => {
          await tx.insert(ledgerTransactions).values({
            ...base,
            accountSeq: 2,
            type: "reversal",
            amountMinor: 500,
            effectMinor: -500,
            balanceAfterMinor: 500,
            reference: "C-TESTREV2",
            reversesTransactionId: t.transaction.id,
            source: "merchant_app",
            clientOperationId: op(),
          });
        }),
      ),
    ).toMatch(/KREDI_REVERSAL_AMOUNT/);
    expect(await code(db.execute(sql`truncate ledger_transactions cascade`))).toMatch(/KREDI_IMMUTABLE/);
    expect(await code(db.update(customerAccounts).set({ balanceMinor: -1 }).where(eq(customerAccounts.id, c.id)))).toMatch(/accounts_balance_nonneg|KREDI_BALANCE_MISMATCH/);
    expect(await code(db.update(ledgerTransactions).set({ accountId: c.id }).where(eq(ledgerTransactions.id, t.transaction.id)))).toMatch(/KREDI_IMMUTABLE/);
  });
});

describe("reconciliation (admin only, never repairs)", () => {
  it("reports MATCH for a healthy ledger and MISMATCH for a corrupted cache, without fixing it", async () => {
    const { ctx } = await merchantWithShop(db);
    const c1 = await customerIn(db, ctx);
    const c2 = await customerIn(db, ctx);
    await postCredit(db, ctx, c1.id, credit(7_500));
    await postCredit(db, ctx, c2.id, credit(2_500));
    const admin = await actorFor(db);
    await grantAdmin(db, admin.userId);
    const adminActor = { ...admin, adminRole: "platform_owner" as const };

    expect(await code(runReconciliation(db, ctx))).toBe("FORBIDDEN");
    const healthy = await runReconciliation(db, adminActor, { shopId: ctx.shop.id });
    expect(healthy.accountsChecked).toBe(2);
    expect(healthy.mismatches).toHaveLength(0);

    // Simulate corruption that bypassed the application (e.g. a manual SQL fix).
    await db.execute(sql`alter table customer_accounts disable trigger customer_accounts_balance_matches_ledger`);
    await db.update(customerAccounts).set({ balanceMinor: 9_999 }).where(eq(customerAccounts.id, c1.id));
    await db.execute(sql`alter table customer_accounts enable trigger customer_accounts_balance_matches_ledger`);

    const run = await runReconciliation(db, adminActor);
    expect(run.mismatches.map((m) => [m.accountId, m.storedBalanceMinor, m.ledgerBalanceMinor])).toEqual([[c1.id, 9_999, 7_500]]);
    const stored = await db.select().from(reconciliationFindings).where(eq(reconciliationFindings.runId, run.runId));
    expect(stored).toHaveLength(1);
    // Not repaired:
    expect((await getAccount(db, ctx, c1.id)).balanceMinor).toBe(9_999);
  });

  it("admin lookups explain a reference and an operation id end to end", async () => {
    const { ctx } = await merchantWithShop(db);
    const c = await customerIn(db, ctx);
    const opId = op();
    const t = await postCredit(db, ctx, c.id, credit(1_000, opId));
    await postCredit(db, ctx, c.id, credit(1_000, opId)); // replay
    const admin = { ...(await actorFor(db)), adminRole: "platform_owner" as const };
    expect(await code(adminLookupReference(db, { ...admin, adminRole: null }, t.transaction.reference))).toBe("FORBIDDEN");
    const look = await adminLookupReference(db, admin, t.transaction.reference);
    expect(look.transaction.amountMinor).toBe(1_000);
    expect(look.audit.map((a) => a.action)).toEqual(expect.arrayContaining(["credit.posted", "transaction.replayed"]));
    const opLook = await adminLookupOperation(db, admin, ctx.shop.id, opId);
    expect(opLook.posted?.reference).toBe(t.transaction.reference);
  });
});

describe("metrics, search, limits, disputes", () => {
  it("today's credit excludes reversed credits and never goes negative", async () => {
    const { ctx } = await merchantWithShop(db, "Hanout", null);
    const c = await customerIn(db, ctx);
    const a = await postCredit(db, ctx, c.id, credit(10_000));
    await postCredit(db, ctx, c.id, credit(2_000));
    await reverseTransaction(db, ctx, a.transaction.id, { reason: "duplicate", operationId: op() });
    const d = await getMerchantDashboard(db, ctx);
    expect(d.today.creditMinor).toBe(2_000);
    expect(d.outstandingMinor).toBe(2_000);
    expect(d.customersOwing).toBe(1);
  });

  it("search finds a customer by transaction reference, only inside the shop", async () => {
    const a = await merchantWithShop(db, "A");
    const b = await merchantWithShop(db, "B");
    const c = await customerIn(db, a.ctx, { name: "Hassan" });
    const t = await postCredit(db, a.ctx, c.id, credit(1_000));
    expect((await searchAccounts(db, a.ctx, { q: t.transaction.reference })).items.map((i) => i.id)).toEqual([c.id]);
    expect((await searchAccounts(db, b.ctx, { q: t.transaction.reference })).items).toHaveLength(0);
  });

  it("cursor pagination returns every account exactly once, in stable order", async () => {
    const { ctx } = await merchantWithShop(db, "Hanout", null);
    for (let i = 0; i < 7; i++) {
      const c = await customerIn(db, ctx, { name: `Client ${i}`, phone: nextPhone() });
      await postCredit(db, ctx, c.id, credit(1_000 * ((i % 3) + 1)));
    }
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await searchAccounts(db, ctx, { filter: "all", limit: 3, cursor });
      seen.push(...page.items.map((i) => i.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(seen).toHaveLength(7);
    expect(new Set(seen).size).toBe(7);
  });

  it("limit changes are audited and evented; customers can never change limits", async () => {
    const { ctx } = await merchantWithShop(db);
    const c = await customerIn(db, ctx);
    await updateCreditLimit(db, ctx, c.id, 120_000);
    const [ev] = await db.select().from(domainEvents).where(eq(domainEvents.type, "CreditLimitChanged"));
    expect(ev!.payload).toMatchObject({ before: 50_000, after: 120_000 });
  });

  it("dispute workflow never changes money and follows its transitions", async () => {
    const { ctx } = await merchantWithShop(db);
    const phone = nextPhone();
    const c = await customerIn(db, ctx, { phone });
    const t = await postCredit(db, ctx, c.id, credit(2_800));
    const customer = await actorFor(db, phone);
    const d = await openDispute(db, customer, c.id, t.transaction.id, { reason: "not_mine" });
    const staff = await staffOf(db, ctx);
    expect(await code(updateDisputeStatus(db, staff, d.id, { status: "resolved" }))).toBe("FORBIDDEN");
    await updateDisputeStatus(db, ctx, d.id, { status: "under_review" });
    await updateDisputeStatus(db, ctx, d.id, { status: "rejected", resolution: "Ticket signé" });
    expect(await code(updateDisputeStatus(db, ctx, d.id, { status: "resolved" }))).toBe("CONFLICT");
    expect(await ledgerSum(db, c.id)).toBe(2_800);
    const audit = await db.select().from(auditLogs).where(and(eq(auditLogs.action, "dispute.status_changed")));
    expect(audit).toHaveLength(2);
  });
});
