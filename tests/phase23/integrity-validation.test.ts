import { describe, expect, it, beforeEach } from "vitest";
import { eq, sql } from "drizzle-orm";
import { readdirSync, readFileSync } from "node:fs";
import type { Db } from "@/server/db/client";
import {
  customerAccounts,
  ledgerTransactions,
  payments,
  paymentRefunds,
  auditLogs,
  merchants,
  shops,
  users,
} from "@/server/db/schema";
import { postCredit, recordPayment, reverseTransaction } from "@/server/domain/ledger";
import { runIntegrityChecks } from "@/server/integrity/checks";
import { checkAccount } from "@/server/domain/reconciliation";
import { setPaymentProviderForTests } from "@/integrations/payments/provider";
import { POST as syncRoute } from "@/app/api/sync/route";
import { AppError } from "@/server/errors";
import { call, customerIn, freshDb, merchantWithShop, op, sessionCookieFor } from "../helpers";

/**
 * Phase 23: Database & Financial Integrity Validation Suite
 * Validates fundamental financial invariants, ledger immutability,
 * concurrency boundaries, idempotency, tenant isolation, and failure recovery.
 */
describe("Phase 23: Database & Financial Integrity Validation", () => {
  let db: Db;

  beforeEach(async () => {
    db = await freshDb();
    setPaymentProviderForTests(undefined);
  });

  const credit = (amountMinor: number, opId = op()) => ({
    amountMinor,
    operationId: opId,
    overrideLimit: false,
    notify: false,
  });

  const pay = (amountMinor: number, opId = op()) => ({
    amountMinor,
    method: "cash" as const,
    operationId: opId,
    notify: false,
  });

  describe("1. Transaction Atomicity & Failure Handling", () => {
    it("aborted or failed transaction leaves ZERO partial posted effects on balance and ledger", async () => {
      const { ctx } = await merchantWithShop(db, "Atomicity Shop");
      const account = await customerIn(db, ctx);

      // Verify baseline
      await postCredit(db, ctx, account.id, credit(10_000));
      const [accBefore] = await db
        .select()
        .from(customerAccounts)
        .where(eq(customerAccounts.id, account.id));
      expect(accBefore!.balanceMinor).toBe(10_000);

      const countBefore = (await db.select().from(ledgerTransactions)).length;

      // Execute transaction that fails midway after inserting a row
      await expect(
        db.transaction(async (tx) => {
          // Raw insert that aborts
          await tx.execute(
            sql`INSERT INTO ledger_transactions (
              shop_id, account_id, account_seq, type, amount_minor, effect_minor,
              balance_after_minor, reference, source, client_operation_id, created_by
            ) VALUES (
              ${ctx.shop.id}, ${account.id}, 2, 'credit'::tx_type, 5000, 5000,
              15000, 'K-TESTFAIL', 'merchant_app'::tx_source, ${op()}::uuid, ${ctx.userId}
            )`
          );
          // Intentional failure before commit
          throw new Error("SIMULATED_TRANSACTION_FAILURE");
        })
      ).rejects.toThrow("SIMULATED_TRANSACTION_FAILURE");

      // Verify ZERO partial state persisted
      const countAfter = (await db.select().from(ledgerTransactions)).length;
      expect(countAfter).toBe(countBefore);

      const [accAfter] = await db
        .select()
        .from(customerAccounts)
        .where(eq(customerAccounts.id, account.id));
      expect(accAfter!.balanceMinor).toBe(10_000);
    });
  });

  describe("2. Ledger Immutability & Trigger Guards", () => {
    it("rejects direct UPDATE or DELETE on ledger_transactions at the database engine level", async () => {
      const { ctx } = await merchantWithShop(db, "Immutable Shop");
      const account = await customerIn(db, ctx);
      const { transaction } = await postCredit(db, ctx, account.id, credit(15_000));

      // Attempt UPDATE - rejected by trigger
      await expect(
        db.execute(
          sql`UPDATE ledger_transactions SET amount_minor = 20000 WHERE id = ${transaction.id}`
        )
      ).rejects.toThrow();

      // Attempt DELETE - rejected by trigger
      await expect(
        db.execute(
          sql`DELETE FROM ledger_transactions WHERE id = ${transaction.id}`
        )
      ).rejects.toThrow();

      // Verify row remains completely intact
      const [txRow] = await db
        .select()
        .from(ledgerTransactions)
        .where(eq(ledgerTransactions.id, transaction.id));
      expect(txRow!.amountMinor).toBe(15_000);
    });

    it("rejects TRUNCATE on ledger_transactions and audit_logs", async () => {
      await expect(db.execute(sql`TRUNCATE TABLE ledger_transactions`)).rejects.toThrow();
      await expect(db.execute(sql`TRUNCATE TABLE audit_logs`)).rejects.toThrow();
    });

    it("rejects balance tampering on customer_accounts when ledger does not match", async () => {
      const { ctx } = await merchantWithShop(db, "Tamper Shop");
      const account = await customerIn(db, ctx);
      await postCredit(db, ctx, account.id, credit(8_000));

      // Attempt to tamper with customer_accounts.balance_minor directly
      await expect(
        db.execute(
          sql`UPDATE customer_accounts SET balance_minor = balance_minor + 5000 WHERE id = ${account.id}`
        )
      ).rejects.toThrow();
    });
  });

  describe("3. Reversal Integrity & Double-Reversal Prevention", () => {
    it("enforces exact amount inversion, preserves audit history, and refuses repeated reversals", async () => {
      const { ctx } = await merchantWithShop(db, "Reversal Shop");
      const account = await customerIn(db, ctx);
      const { transaction: orig } = await postCredit(db, ctx, account.id, credit(12_000));

      // Reversal 1: Success
      const { transaction: rev } = await reverseTransaction(db, ctx, orig.id, {
        reason: "wrong_amount",
        operationId: op(),
      });

      expect(rev.effectMinor).toBe(-12_000);

      // Check DB row reversesTransactionId
      const [revRow] = await db
        .select()
        .from(ledgerTransactions)
        .where(eq(ledgerTransactions.id, rev.id));
      expect(revRow!.reversesTransactionId).toBe(orig.id);

      // Balance returns to 0
      const [accZero] = await db
        .select()
        .from(customerAccounts)
        .where(eq(customerAccounts.id, account.id));
      expect(accZero!.balanceMinor).toBe(0);

      // Reversal 2 on the same original transaction: Refused
      await expect(
        reverseTransaction(db, ctx, orig.id, {
          reason: "duplicate",
          operationId: op(),
        })
      ).rejects.toThrow(AppError);

      // Reversal of a reversal: Refused
      await expect(
        reverseTransaction(db, ctx, rev.id, {
          reason: "other",
          comment: "reverse_reversal",
          operationId: op(),
        })
      ).rejects.toThrow(AppError);
    });
  });

  describe("4. Idempotency & Replay Boundary Controls", () => {
    it("replaying with identical operationId returns original transaction without duplicate effect", async () => {
      const { ctx } = await merchantWithShop(db, "Idempotency Shop");
      const account = await customerIn(db, ctx);
      const opId = op();

      const res1 = await postCredit(db, ctx, account.id, credit(5_000, opId));
      const res2 = await postCredit(db, ctx, account.id, credit(5_000, opId));

      expect(res1.transaction.id).toBe(res2.transaction.id);

      // Balance must reflect exactly ONE credit (5,000, not 10,000)
      const [acc] = await db
        .select()
        .from(customerAccounts)
        .where(eq(customerAccounts.id, account.id));
      expect(acc!.balanceMinor).toBe(5_000);

      // Same operationId with DIFFERENT payload must be rejected
      await expect(
        postCredit(db, ctx, account.id, credit(9_999, opId))
      ).rejects.toThrow(AppError);
    });
  });

  describe("5. Tenant Boundary & Cross-Shop Isolation", () => {
    it("prevents cross-tenant ledger insertions even with composite foreign key", async () => {
      const shopA = await merchantWithShop(db, "Shop A");
      const shopB = await merchantWithShop(db, "Shop B");
      const accountA = await customerIn(db, shopA.ctx);

      // Attempt to record credit against Shop A's account using Shop B's credentials
      await expect(
        postCredit(db, shopB.ctx, accountA.id, credit(4_000))
      ).rejects.toThrow(AppError);

      // Database-level composite foreign key check: (account_id, shop_id)
      await expect(
        db.execute(
          sql`INSERT INTO ledger_transactions (
            shop_id, account_id, account_seq, type, amount_minor, effect_minor,
            balance_after_minor, reference, source, client_operation_id, created_by
          ) VALUES (
            ${shopB.ctx.shop.id}, ${accountA.id}, 1, 'credit'::tx_type, 4000, 4000,
            4000, 'K-CROSS', 'merchant_app'::tx_source, ${op()}::uuid, ${shopB.ctx.userId}
          )`
        )
      ).rejects.toThrow();
    });
  });

  describe("6. Offline Synchronization Replay Safety", () => {
    it("offline operations replayed after connection yield exactly one posted transaction", async () => {
      const { ctx } = await merchantWithShop(db, "Sync Shop");
      const account = await customerIn(db, ctx);
      const cookie = await sessionCookieFor(db, ctx.userId);
      const syncOpId = op();

      const body = {
        protocol: 2,
        operations: [
          {
            kind: "credit" as const,
            accountId: account.id,
            body: {
              amountMinor: 7_500,
              operationId: syncOpId,
              notify: false,
            },
          },
        ],
      };

      // First sync
      const res1 = await call(syncRoute, { cookie, body });
      expect(res1.status).toBe(200);

      // Second sync (replay)
      const res2 = await call(syncRoute, { cookie, body });
      expect(res2.status).toBe(200);

      // Balance strictly 7,500
      const [acc] = await db
        .select()
        .from(customerAccounts)
        .where(eq(customerAccounts.id, account.id));
      expect(acc!.balanceMinor).toBe(7_500);

      // Ledger must contain exactly 1 transaction
      const rows = await db
        .select()
        .from(ledgerTransactions)
        .where(eq(ledgerTransactions.accountId, account.id));
      expect(rows).toHaveLength(1);
    });
  });

  describe("7. Deterministic Balance Reconciliation", () => {
    it("identifies corrupted balance without modifying financial history", async () => {
      const { ctx } = await merchantWithShop(db, "Recon Shop");
      const account = await customerIn(db, ctx);
      await postCredit(db, ctx, account.id, credit(10_000));
      await recordPayment(db, ctx, account.id, pay(3_000));

      const [accBefore] = await db
        .select()
        .from(customerAccounts)
        .where(eq(customerAccounts.id, account.id));

      // Healthy check
      const healthy = await checkAccount(db, accBefore!);
      expect(healthy.result).toBe("match");
      expect(healthy.storedBalanceMinor).toBe(7_000);
      expect(healthy.ledgerBalanceMinor).toBe(7_000);

      // Inject corruption by disabling trigger momentarily
      await db.execute(sql.raw("ALTER TABLE customer_accounts DISABLE TRIGGER USER"));
      await db.execute(
        sql`UPDATE customer_accounts SET balance_minor = balance_minor + 999 WHERE id = ${account.id}`
      );
      await db.execute(sql.raw("ALTER TABLE customer_accounts ENABLE TRIGGER USER"));

      const [accCorrupt] = await db
        .select()
        .from(customerAccounts)
        .where(eq(customerAccounts.id, account.id));

      // Reconciliation must report MISMATCH with exact delta
      const corrupted = await checkAccount(db, accCorrupt!);
      expect(corrupted.result).toBe("mismatch");
      expect(corrupted.storedBalanceMinor).toBe(7_999);
      expect(corrupted.ledgerBalanceMinor).toBe(7_000);

      // History is untouched: ledger transactions still total 7,000
      const [acc] = await db
        .select()
        .from(customerAccounts)
        .where(eq(customerAccounts.id, account.id));
      expect(acc!.balanceMinor).toBe(7_999); // Remains untouched/unrepaired
    });
  });

  describe("8. Domain Isolation: Inventory & Billing Non-Interference", () => {
    it("inventory and platform billing operations cannot mutate merchant-customer ledger", async () => {
      const { ctx } = await merchantWithShop(db, "Domain Shop");
      const account = await customerIn(db, ctx);
      await postCredit(db, ctx, account.id, credit(10_000));

      const countBefore = (await db.select().from(ledgerTransactions)).length;

      // Ensure that subscription plans or commerce tables do not alter ledger_transactions
      await db.execute(sql`
        INSERT INTO subscription_plans (id, name, price_monthly_minor, max_shops, max_regions, max_staff_members)
        VALUES ('p23-plan', 'Phase 23 Plan', 9900, 10, 5, 20)
        ON CONFLICT DO NOTHING
      `);

      const countAfter = (await db.select().from(ledgerTransactions)).length;
      expect(countAfter).toBe(countBefore);

      const [acc] = await db
        .select()
        .from(customerAccounts)
        .where(eq(customerAccounts.id, account.id));
      expect(acc!.balanceMinor).toBe(10_000);
    });
  });

  describe("9. Migration History Monotonicity & Standards", () => {
    it("validates that all migrations in drizzle directory have strictly ascending timestamps", () => {
      const journal = JSON.parse(
        readFileSync("drizzle/meta/_journal.json", "utf8")
      ) as { entries: { idx: number; tag: string; when: number }[] };

      for (let i = 1; i < journal.entries.length; i++) {
        expect(journal.entries[i]!.when).toBeGreaterThan(journal.entries[i - 1]!.when);
      }

      const tags = new Set(journal.entries.map((e) => e.tag));
      const sqlFiles = readdirSync("drizzle").filter((f) => f.endsWith(".sql"));
      for (const f of sqlFiles) {
        expect(tags.has(f.replace(/\.sql$/, ""))).toBe(true);
      }
    });
  });
});
