import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/server/db/client";
import { eq, sql } from "drizzle-orm";
import { adminSession, customerIn, freshDb, merchantWithShop, op } from "../helpers";
import { customerAccounts, ledgerTransactions } from "@/server/db/schema";
import { postCredit, recordPayment, reverseTransaction } from "@/server/domain/ledger";
import { checkAccount, runReconciliation } from "@/server/domain/reconciliation";
import { AppError } from "@/server/errors";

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

describe("Phase 8: Financial Invariants & Integrity", () => {
  // A fresh, migrated database per test, created under the hook timeout (not inside the test body).
  let db: Db;
  beforeEach(async () => {
    db = await freshDb();
  });

  it("Immutability (§20): database triggers block UPDATE, DELETE, and TRUNCATE on ledger_transactions and audit_logs", async () => {
    const { ctx } = await merchantWithShop(db);
    const cust = await customerIn(db, ctx);

    const credit = await postCredit(db, ctx, cust.id, {
      amountMinor: 50_000,
      operationId: op(),
      overrideLimit: false,
      notify: false,
    });

    // 1. Direct raw SQL UPDATE on ledger_transactions -> must fail
    expect(await code(db.execute(sql`UPDATE ledger_transactions SET amount_minor = 1000 WHERE id = ${credit.transaction.id}`))).toMatch(/KREDI_IMMUTABLE/);

    // 2. Direct raw SQL DELETE on ledger_transactions -> must fail
    expect(await code(db.execute(sql`DELETE FROM ledger_transactions WHERE id = ${credit.transaction.id}`))).toMatch(/KREDI_IMMUTABLE/);

    // 3. Direct raw SQL TRUNCATE on ledger_transactions -> must fail
    expect(await code(db.execute(sql`TRUNCATE ledger_transactions cascade`))).toMatch(/KREDI_IMMUTABLE/);

    // 4. Immutability on audit_logs
    expect(await code(db.execute(sql`UPDATE audit_logs SET action = 'tampered'`))).toMatch(/KREDI_IMMUTABLE/);
    expect(await code(db.execute(sql`DELETE FROM audit_logs`))).toMatch(/KREDI_IMMUTABLE/);
    expect(await code(db.execute(sql`TRUNCATE audit_logs cascade`))).toMatch(/KREDI_IMMUTABLE/);
  });

  it("Reversal invariants (§20): a transaction cannot be reversed twice and a reversal cannot be reversed", async () => {
    const { ctx } = await merchantWithShop(db);
    const cust = await customerIn(db, ctx);

    const credit = await postCredit(db, ctx, cust.id, {
      amountMinor: 30_000,
      operationId: op(),
      overrideLimit: false,
      notify: false,
    });

    // First reversal succeeds
    const rev1 = await reverseTransaction(db, ctx, credit.transaction.id, {
      operationId: op(),
      reason: "wrong_amount",
    });
    expect(rev1.transaction.type).toBe("reversal");
    expect(rev1.account.balanceMinor).toBe(0);

    // Second reversal of the original credit must fail
    await expect(
      reverseTransaction(db, ctx, credit.transaction.id, {
        operationId: op(),
        reason: "wrong_amount",
      }),
    ).rejects.toThrow("ALREADY_REVERSED");

    // Attempting to reverse the reversal itself must fail
    await expect(
      reverseTransaction(db, ctx, rev1.transaction.id, {
        operationId: op(),
        reason: "wrong_amount",
      }),
    ).rejects.toThrow("CANNOT_REVERSE");
  });

  it("Balance non-negativity (§20): customer balance can never become negative", async () => {
    const { ctx } = await merchantWithShop(db);
    const cust = await customerIn(db, ctx);

    // Credit 200 MAD
    await postCredit(db, ctx, cust.id, {
      amountMinor: 20_000,
      operationId: op(),
      overrideLimit: false,
      notify: false,
    });

    // Attempt to pay 300 MAD (overpayment on 200 MAD balance)
    await expect(
      recordPayment(db, ctx, cust.id, {
        amountMinor: 30_000,
        method: "cash",
        operationId: op(),
        notify: false,
      }),
    ).rejects.toThrow("AMOUNT_EXCEEDS_BALANCE");

    // Direct SQL attempt to set negative balance violates check constraint
    expect(await code(db.execute(sql`UPDATE customer_accounts SET balance_minor = -500 WHERE id = ${cust.id}`))).toMatch(/accounts_balance_nonneg/);
  });

  it("Idempotency (§20): repeated requests replay the exact transaction without duplicate ledger rows", async () => {
    const { ctx } = await merchantWithShop(db);
    const cust = await customerIn(db, ctx);
    const idempotencyKey = op();

    // First request
    const first = await postCredit(db, ctx, cust.id, {
      amountMinor: 15_000,
      operationId: idempotencyKey,
      overrideLimit: false,
      notify: false,
    });
    expect(first.replayed).toBe(false);
    expect(first.account.balanceMinor).toBe(15_000);

    // Second identical request with same operationId
    const second = await postCredit(db, ctx, cust.id, {
      amountMinor: 15_000,
      operationId: idempotencyKey,
      overrideLimit: false,
      notify: false,
    });
    expect(second.replayed).toBe(true);
    expect(second.transaction.id).toBe(first.transaction.id);
    expect(second.transaction.reference).toBe(first.transaction.reference);
    expect(second.account.balanceMinor).toBe(15_000); // Balance unchanged!

    // Verify row count in DB
    const [row] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(ledgerTransactions)
      .where(eq(ledgerTransactions.accountId, cust.id));
    expect(row?.count).toBe(1);
  });

  it("Reconciliation (§25): stored balance reconciles 100% against ledger-derived balance across all accounts", async () => {
    const { ctx } = await merchantWithShop(db);
    const { actor: adminActor } = await adminSession(db, "platform_owner");

    const cust1 = await customerIn(db, ctx, { name: "Recon Cust 1" });
    const cust2 = await customerIn(db, ctx, { name: "Recon Cust 2" });

    // Customer 1: credit 500, pay 200 -> balance 300
    await postCredit(db, ctx, cust1.id, { amountMinor: 50_000, operationId: op(), overrideLimit: false, notify: false });
    await recordPayment(db, ctx, cust1.id, { amountMinor: 20_000, method: "cash", operationId: op(), notify: false });

    // Customer 2: credit 400, credit 100, reverse 100 -> balance 400
    await postCredit(db, ctx, cust2.id, { amountMinor: 40_000, operationId: op(), overrideLimit: false, notify: false });
    const c2 = await postCredit(db, ctx, cust2.id, { amountMinor: 10_000, operationId: op(), overrideLimit: false, notify: false });
    await reverseTransaction(db, ctx, c2.transaction.id, { operationId: op(), reason: "wrong_amount" });

    // Verify each individual account matches
    const [acc1] = await db.select().from(customerAccounts).where(eq(customerAccounts.id, cust1.id));
    const [acc2] = await db.select().from(customerAccounts).where(eq(customerAccounts.id, cust2.id));
    expect((await checkAccount(db, acc1!)).result).toBe("match");
    expect((await checkAccount(db, acc2!)).result).toBe("match");

    // Run admin reconciliation run across the platform
    const recon = await runReconciliation(db, adminActor, { shopId: ctx.shop.id });
    expect(recon.mismatches).toHaveLength(0);
    expect(recon.accountsChecked).toBeGreaterThanOrEqual(2);
  });
});
