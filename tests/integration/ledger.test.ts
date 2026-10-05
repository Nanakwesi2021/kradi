import { beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import { auditLogs, customerAccounts, domainEvents, ledgerTransactions, notifications } from "@/server/db/schema";
import { dispatchDomainEvents } from "@/server/domain/notifications";
import { getTransaction, ledgerSum, postCredit, recordCashSale, recordPayment, reverseTransaction } from "@/server/domain/ledger";
import { getAccount } from "@/server/domain/customers";
import { AppError } from "@/server/errors";
import { customerIn, freshDb, merchantWithShop, op, staffOf } from "../helpers";

let db: Db;
beforeEach(async () => {
  db = await freshDb();
});

const credit = (amountMinor: number, operationId = op(), overrideLimit = false) => ({ amountMinor, operationId, overrideLimit, notify: true });
const pay = (amountMinor: number, operationId = op()) => ({ amountMinor, method: "cash" as const, operationId, notify: true });

/** Drizzle wraps driver errors; the Postgres message is on `cause`. */
async function dbError(p: PromiseLike<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    const err = e as { message?: string; cause?: { message?: string } };
    return `${err.message ?? ""} ${err.cause?.message ?? ""}`;
  }
  return "no error";
}

async function expectCode(p: Promise<unknown>, code: string) {
  await expect(p).rejects.toSatisfy((e: unknown) => e instanceof AppError && e.code === code);
}

describe("credit and payment", () => {
  it("posts credit, records payment, and keeps the cached balance equal to the ledger", async () => {
    const { ctx } = await merchantWithShop(db);
    const c = await customerIn(db, ctx);
    const r1 = await postCredit(db, ctx, c.id, { ...credit(12_000), note: "Pain, lait" });
    expect(r1.previousBalanceMinor).toBe(0);
    expect(r1.account.balanceMinor).toBe(12_000);
    const r2 = await postCredit(db, ctx, c.id, credit(2_800));
    expect(r2.previousBalanceMinor).toBe(12_000);
    expect(r2.transaction.balanceAfterMinor).toBe(14_800);
    const r3 = await recordPayment(db, ctx, c.id, pay(5_000));
    expect(r3.account.balanceMinor).toBe(9_800);
    expect(r3.transaction.effectMinor).toBe(-5_000);
    expect(await ledgerSum(db, c.id)).toBe(9_800);
    expect((await getAccount(db, ctx, c.id)).balanceMinor).toBe(9_800);
  });

  it("writes the audit record and the domain event in the same transaction; the message comes from the event", async () => {
    const { ctx } = await merchantWithShop(db);
    const c = await customerIn(db, ctx);
    const r = await postCredit(db, ctx, c.id, credit(2_800));
    const audit = await db.select().from(auditLogs).where(eq(auditLogs.entityId, r.transaction.id));
    expect(audit.map((a) => a.action)).toEqual(["credit.posted"]);
    expect(audit[0]!.actorUserId).toBe(ctx.userId);
    const events = await db.select().from(domainEvents).where(eq(domainEvents.aggregateId, r.transaction.id));
    expect(events.map((e) => e.type)).toEqual(["CreditPosted"]);
    // No message row is written by the money transaction itself (Phase 4: event-driven).
    expect(await db.select().from(notifications).where(eq(notifications.template, "credit"))).toHaveLength(0);
    await dispatchDomainEvents(db);
    const queued = await db.select().from(notifications).where(eq(notifications.template, "credit"));
    expect(queued).toHaveLength(1);
    expect(queued[0]!.status).toBe("queued");
    expect(queued[0]!.transactionId).toBe(r.transaction.id);
  });

  it("refuses a credit above the limit, lets the owner override with an audit trail, never lets staff override", async () => {
    const { ctx } = await merchantWithShop(db);
    const c = await customerIn(db, ctx, { limit: 50_000 });
    await postCredit(db, ctx, c.id, credit(47_200));
    await expectCode(postCredit(db, ctx, c.id, credit(5_000)), "CREDIT_LIMIT_EXCEEDED");
    const staff = await staffOf(db, ctx);
    await expectCode(postCredit(db, staff, c.id, { ...credit(5_000, op(), true), overrideReason: "Je veux" }), "FORBIDDEN");
    await expectCode(postCredit(db, ctx, c.id, credit(5_000, op(), true)), "VALIDATION"); // reason required
    const r = await postCredit(db, ctx, c.id, { ...credit(5_000, op(), true), overrideReason: "Client de confiance" });
    expect(r.account.balanceMinor).toBe(52_200);
    const overrides = await db.select().from(auditLogs).where(eq(auditLogs.action, "credit.over_limit_override"));
    expect(overrides).toHaveLength(1);
  });

  it("refuses a payment larger than the balance and amounts above the shop cap", async () => {
    const { ctx } = await merchantWithShop(db);
    const c = await customerIn(db, ctx);
    await postCredit(db, ctx, c.id, credit(14_800));
    await expectCode(recordPayment(db, ctx, c.id, pay(14_801)), "AMOUNT_EXCEEDS_BALANCE");
    await expectCode(postCredit(db, ctx, c.id, credit(ctx.shop.maxTransactionMinor + 1)), "AMOUNT_TOO_LARGE");
    expect(await ledgerSum(db, c.id)).toBe(14_800);
  });
});

describe("idempotency", () => {
  it("a duplicate credit request does not create duplicate debt", async () => {
    const { ctx } = await merchantWithShop(db);
    const c = await customerIn(db, ctx);
    const id = op();
    const a = await postCredit(db, ctx, c.id, credit(2_800, id));
    const b = await postCredit(db, ctx, c.id, credit(2_800, id));
    expect(b.replayed).toBe(true);
    expect(b.transaction.id).toBe(a.transaction.id);
    const rows = await db.select().from(ledgerTransactions).where(eq(ledgerTransactions.accountId, c.id));
    expect(rows).toHaveLength(1);
    expect(await ledgerSum(db, c.id)).toBe(2_800);
  });

  it("concurrent retries of the same credit post once", async () => {
    const { ctx } = await merchantWithShop(db);
    const c = await customerIn(db, ctx);
    const id = op();
    const results = await Promise.all([1, 2, 3].map(() => postCredit(db, ctx, c.id, credit(2_800, id))));
    expect(new Set(results.map((r) => r.transaction.id)).size).toBe(1);
    expect(await ledgerSum(db, c.id)).toBe(2_800);
  });

  it("a duplicate payment request does not create a duplicate payment", async () => {
    const { ctx } = await merchantWithShop(db);
    const c = await customerIn(db, ctx);
    await postCredit(db, ctx, c.id, credit(14_800));
    const id = op();
    await recordPayment(db, ctx, c.id, pay(5_000, id));
    const again = await recordPayment(db, ctx, c.id, pay(5_000, id));
    expect(again.replayed).toBe(true);
    expect(await ledgerSum(db, c.id)).toBe(9_800);
  });

  it("the same operation id with different content is refused", async () => {
    const { ctx } = await merchantWithShop(db);
    const c = await customerIn(db, ctx);
    const id = op();
    await postCredit(db, ctx, c.id, credit(2_800, id));
    await expectCode(postCredit(db, ctx, c.id, credit(9_900, id)), "IDEMPOTENCY_MISMATCH");
  });

  it("cash sales are idempotent too", async () => {
    const { ctx } = await merchantWithShop(db);
    const id = op();
    const a = await recordCashSale(db, ctx, { amountMinor: 2_800, operationId: id });
    const b = await recordCashSale(db, ctx, { amountMinor: 2_800, operationId: id });
    expect(b.replayed).toBe(true);
    expect(b.id).toBe(a.id);
  });
});

describe("reversal and immutability", () => {
  it("a correction appends rows and never alters the original", async () => {
    const { ctx } = await merchantWithShop(db);
    const c = await customerIn(db, ctx);
    const orig = await postCredit(db, ctx, c.id, credit(7_200));
    const before = await getTransaction(db, ctx.shop.id, orig.transaction.id);
    const r = await reverseTransaction(db, ctx, orig.transaction.id, {
      reason: "wrong_amount",
      replacementAmountMinor: 2_700,
      operationId: op(),
    });
    expect(r.account.balanceMinor).toBe(2_700);
    const after = await getTransaction(db, ctx.shop.id, orig.transaction.id);
    expect({ ...after, reversedById: null, reversedByReference: null, status: "posted" }).toEqual(before);
    expect(after.status).toBe("reversed");
    expect(after.reversedById).toBe(r.transaction.id);
    const rows = await db.select().from(ledgerTransactions).where(eq(ledgerTransactions.accountId, c.id));
    expect(rows.map((x) => x.type).sort()).toEqual(["credit", "credit", "reversal"]);
    expect(await ledgerSum(db, c.id)).toBe(2_700);
  });

  it("a transaction can only be reversed once, and reversals cannot be reversed", async () => {
    const { ctx } = await merchantWithShop(db);
    const c = await customerIn(db, ctx);
    const orig = await postCredit(db, ctx, c.id, credit(7_200));
    const r = await reverseTransaction(db, ctx, orig.transaction.id, { reason: "duplicate", operationId: op() });
    await expectCode(reverseTransaction(db, ctx, orig.transaction.id, { reason: "duplicate", operationId: op() }), "ALREADY_REVERSED");
    await expectCode(reverseTransaction(db, ctx, r.transaction.id, { reason: "duplicate", operationId: op() }), "CANNOT_REVERSE");
  });

  it("the database rejects UPDATE and DELETE on ledger and audit rows", async () => {
    const { ctx } = await merchantWithShop(db);
    const c = await customerIn(db, ctx);
    const t = await postCredit(db, ctx, c.id, credit(2_800));
    expect(await dbError(db.update(ledgerTransactions).set({ amountMinor: 1 }).where(eq(ledgerTransactions.id, t.transaction.id)))).toMatch(/KREDI_IMMUTABLE/);
    expect(await dbError(db.delete(ledgerTransactions).where(eq(ledgerTransactions.id, t.transaction.id)))).toMatch(/KREDI_IMMUTABLE/);
    expect(await dbError(db.delete(auditLogs))).toMatch(/KREDI_IMMUTABLE/);
  });

  it("the database rejects a cached balance that disagrees with the ledger", async () => {
    const { ctx } = await merchantWithShop(db);
    const c = await customerIn(db, ctx);
    await postCredit(db, ctx, c.id, credit(2_800));
    expect(await dbError(db.update(customerAccounts).set({ balanceMinor: 0 }).where(eq(customerAccounts.id, c.id)))).toMatch(/KREDI_BALANCE_MISMATCH/);
    const [row] = await db.select({ b: customerAccounts.balanceMinor }).from(customerAccounts).where(eq(customerAccounts.id, c.id));
    expect(row!.b).toBe(2_800);
  });

  it("money is stored as integers with explicit currency", async () => {
    const { ctx } = await merchantWithShop(db);
    const c = await customerIn(db, ctx);
    await postCredit(db, ctx, c.id, credit(1));
    const res = await db.execute(sql`select pg_typeof(amount_minor)::text as t, currency from ledger_transactions limit 1`);
    const row = (res as unknown as { rows: { t: string; currency: string }[] }).rows[0]!;
    expect(row).toEqual({ t: "bigint", currency: "MAD" });
  });
});
