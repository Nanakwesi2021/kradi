import { describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { customerAccounts, ledgerTransactions } from "@/server/db/schema";
import { checkAccount } from "@/server/domain/reconciliation";
import { postCredit, recordPayment, reverseTransaction } from "@/server/domain/ledger";
import { updateCreditLimit } from "@/server/domain/customers";
import { AppError } from "@/server/errors";
import { customerIn, freshDb, merchantWithShop, op, staffOf } from "../helpers";

/** Small deterministic PRNG (mulberry32) so a failure is reproducible from its seed. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ALLOWED_REJECTIONS = new Set([
  "CREDIT_LIMIT_EXCEEDED",
  "AMOUNT_EXCEEDS_BALANCE",
  "ALREADY_REVERSED",
  "CANNOT_REVERSE",
  "IDEMPOTENCY_MISMATCH",
  "FORBIDDEN",
  "NOT_FOUND",
  "VALIDATION",
]);

describe.each([1, 2, 3])("financial invariants under random operations (seed %i)", (seed) => {
  it("hold after every one of 400 operations", async () => {
    const db = await freshDb();
    const r = rng(seed);
    const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
    const a = await merchantWithShop(db, "A", 100_000);
    const b = await merchantWithShop(db, "B", null);
    const staffA = await staffOf(db, a.ctx);
    const actorsA = [a.ctx, staffA];
    const accountsA = await Promise.all([0, 1, 2, 3].map((i) => customerIn(db, a.ctx, { name: `A${i}` })));
    const accountsB = await Promise.all([0, 1].map((i) => customerIn(db, b.ctx, { name: `B${i}` })));
    const posted: { id: string; opId: string; accountId: string; type: "credit" | "payment"; amountMinor: number }[] = [];
    const firstSnapshot = new Map<string, unknown>();

    for (let step = 0; step < 400; step++) {
      const ctx = pick(actorsA);
      const acc = pick(accountsA);
      const amount = 1 + Math.floor(r() * 30_000);
      const roll = r();
      const countBefore = (await db.select({ n: sql<number>`count(*)::int` }).from(ledgerTransactions))[0]!.n;
      let expectNoNewRows = false;
      try {
        if (roll < 0.35) {
          const opId = op();
          const res = await postCredit(db, ctx, acc.id, { amountMinor: amount, operationId: opId, overrideLimit: false, notify: false });
          posted.push({ id: res.transaction.id, opId, accountId: acc.id, type: "credit", amountMinor: amount });
        } else if (roll < 0.6) {
          const opId = op();
          const res = await recordPayment(db, ctx, acc.id, { amountMinor: amount, method: "cash", operationId: opId, notify: false });
          posted.push({ id: res.transaction.id, opId, accountId: acc.id, type: "payment", amountMinor: amount });
        } else if (roll < 0.7 && posted.length) {
          const t = pick(posted);
          await reverseTransaction(db, pick([a.ctx, staffA]), t.id, { reason: "duplicate", operationId: op() });
        } else if (roll < 0.8 && posted.length) {
          // Replay an earlier operation: same id + same content → no new row; different content → refused.
          const t = pick(posted);
          expectNoNewRows = true;
          const same = r() < 0.5;
          const body = { amountMinor: same ? t.amountMinor : t.amountMinor + 1, operationId: t.opId, notify: false };
          if (t.type === "credit") await postCredit(db, ctx, t.accountId, { ...body, overrideLimit: false });
          else await recordPayment(db, ctx, t.accountId, { ...body, method: "cash" });
        } else if (roll < 0.9) {
          // Cross-tenant attack: shop A acting on shop B's account, B on A's transactions.
          expectNoNewRows = true;
          await postCredit(db, ctx, pick(accountsB).id, { amountMinor: amount, operationId: op(), overrideLimit: false, notify: false });
        } else {
          await updateCreditLimit(db, ctx, acc.id, r() < 0.2 ? null : Math.floor(r() * 200_000));
        }
      } catch (e) {
        if (!(e instanceof AppError) || !ALLOWED_REJECTIONS.has(e.code)) throw e;
      }

      const countAfter = (await db.select({ n: sql<number>`count(*)::int` }).from(ledgerTransactions))[0]!.n;
      if (expectNoNewRows) expect(countAfter, `step ${step}: replay or cross-tenant created rows`).toBe(countBefore);

      // Invariant 3: every account reconciles (cached = ledger sum = chain end), never negative.
      for (const x of [...accountsA, ...accountsB]) {
        const [row] = await db.select().from(customerAccounts).where(eq(customerAccounts.id, x.id));
        const check = await checkAccount(db, row!);
        expect(check.result, `step ${step}: ${check.detail}`).toBe("match");
        expect(row!.balanceMinor).toBeGreaterThanOrEqual(0);
      }
      // Invariant 6: shop B's accounts are untouched by A's actions.
      for (const x of accountsB) {
        expect((await db.select().from(ledgerTransactions).where(eq(ledgerTransactions.accountId, x.id))).length).toBe(0);
      }
      if (step === 50) {
        for (const row of await db.select().from(ledgerTransactions)) firstSnapshot.set(row.id, row);
      }
    }

    // Invariant 1: rows that existed at step 50 are byte-for-byte unchanged.
    for (const row of await db.select().from(ledgerTransactions)) {
      if (firstSnapshot.has(row.id)) expect(row).toEqual(firstSnapshot.get(row.id));
    }
    // Invariant 4: no transaction is reversed twice; every reversal targets a credit/payment of the same account.
    const dupes = await db.execute(sql`select reverses_transaction_id from ledger_transactions where reverses_transaction_id is not null group by 1 having count(*) > 1`);
    expect((dupes as unknown as { rows: unknown[] }).rows).toHaveLength(0);
    const badTargets = await db.execute(sql`
      select r.id from ledger_transactions r join ledger_transactions o on o.id = r.reverses_transaction_id
      where o.type not in ('credit','payment') or o.account_id <> r.account_id or r.effect_minor <> -o.effect_minor`);
    expect((badTargets as unknown as { rows: unknown[] }).rows).toHaveLength(0);
    // Invariant 2: one row per operation id per shop.
    const opDupes = await db.execute(sql`select shop_id, client_operation_id from ledger_transactions group by 1, 2 having count(*) > 1`);
    expect((opDupes as unknown as { rows: unknown[] }).rows).toHaveLength(0);
    expect(posted.length).toBeGreaterThan(50);
  }, 240_000);
});
