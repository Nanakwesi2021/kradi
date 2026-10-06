import { beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import { feeSchedules, idempotencyRecords, journalEntries, journalLines } from "@/server/db/schema";
import { applyBps, assertMinor, MAX_MINOR, sum } from "@/server/finance/money";
import { computeFee, createFeeSchedule, quoteFee } from "@/server/finance/fees";
import { assertTransition, canTransition, EXCEPTION_TRANSITIONS, PERIOD_TRANSITIONS, RECONCILIATION_TRANSITIONS, REFUND_TRANSITIONS, SETTLEMENT_TRANSITIONS } from "@/server/finance/state";
import { idempotent, requestHash } from "@/server/finance/idempotency";
import { closePeriod, postEntry, reverseEntry, startPeriodClose, trialBalance, type Line } from "@/server/finance/journal";
import { AppError } from "@/server/errors";
import { adminSession, freshDb, merchantWithShop, op } from "../helpers";

/**
 * Phase 17 core: money arithmetic, versioned fees, state machines, central
 * idempotency, double-entry journal invariants (in code AND in the database),
 * and property-style checks with a seeded generator (no randomness in CI).
 */
let db: Db;
beforeEach(async () => {
  db = await freshDb();
});

const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return "OK";
  } catch (e) {
    return e instanceof AppError ? e.code : String((e as { cause?: { message?: string } }).cause?.message ?? (e as Error).message);
  }
};

/** Deterministic PRNG (mulberry32): property tests are reproducible. */
function rng(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("money model (§6)", () => {
  it("integer minor units only; half-up rounding; bounds; MAD only", () => {
    expect(applyBps(10_000, 250)).toBe(250); // 100.00 MAD × 2.5% = 2.50
    expect(applyBps(10_001, 250)).toBe(250); // 250.025 → 250
    expect(applyBps(10_020, 250)).toBe(251); // 250.5 → 251 (half-up)
    expect(applyBps(-10_020, 250)).toBe(-251); // symmetric
    expect(applyBps(1, 10_000)).toBe(1);
    expect(() => assertMinor(1.5)).toThrow();
    expect(() => assertMinor(0)).toThrow();
    expect(assertMinor(0, "x", { allowZero: true })).toBe(0);
    expect(() => assertMinor(-1)).toThrow();
    expect(() => assertMinor(MAX_MINOR + 1)).toThrow();
    expect(sum([Number.MAX_SAFE_INTEGER - 1, 1])).toBe(Number.MAX_SAFE_INTEGER);
    expect(() => sum([Number.MAX_SAFE_INTEGER, 1])).toThrow();
  });

  it("property: bps fee equals exact half-up of amount×bps/10000, never negative, monotonic (10 000 seeded cases)", () => {
    const r = rng(17);
    let prevAmount = 0;
    let prevFee = 0;
    for (let i = 0; i < 10_000; i++) {
      const amount = Math.floor(r() * 100_000_000);
      const bps = Math.floor(r() * 10_001);
      const fee = applyBps(amount, bps);
      const exact = (BigInt(amount) * BigInt(bps) * 2n + 10_000n) / 20_000n;
      expect(BigInt(fee)).toBe(exact);
      expect(fee).toBeGreaterThanOrEqual(0);
      if (bps === 250 && amount >= prevAmount) expect(fee).toBeGreaterThanOrEqual(prevFee);
      if (bps === 250) [prevAmount, prevFee] = [amount, fee];
    }
  });
});

describe("fee engine and versioning (§20–§21)", () => {
  it("computes bps / fixed / bps+fixed with min and max", () => {
    expect(computeFee({ method: "bps", bps: 250, fixedMinor: 0, minMinor: 0, maxMinor: null }, 40_000)).toBe(1_000);
    expect(computeFee({ method: "fixed", bps: 0, fixedMinor: 300, minMinor: 0, maxMinor: null }, 40_000)).toBe(300);
    expect(computeFee({ method: "bps_plus_fixed", bps: 250, fixedMinor: 100, minMinor: 0, maxMinor: null }, 40_000)).toBe(1_100);
    expect(computeFee({ method: "bps", bps: 100, fixedMinor: 0, minMinor: 500, maxMinor: null }, 1_000)).toBe(500);
    expect(computeFee({ method: "bps", bps: 1000, fixedMinor: 0, minMinor: 0, maxMinor: 2_000 }, 1_000_000)).toBe(2_000);
    expect(computeFee({ method: "bps", bps: 250, fixedMinor: 0, minMinor: 0, maxMinor: null }, -40_000)).toBe(1_000); // refunds: fee on absolute amount
  });

  it("a new version closes the previous one; history keeps the old price; schedules cannot be edited or deleted", async () => {
    const v1 = await createFeeSchedule(db, null, { feeType: "payment_processing", provider: "sandbox", method: "bps_plus_fixed", bps: 250, fixedMinor: 100, effectiveFrom: new Date("2026-01-01T00:00:00Z") }, { allowPastStart: true });
    const v2 = await createFeeSchedule(db, null, { feeType: "payment_processing", provider: "sandbox", method: "bps_plus_fixed", bps: 200, fixedMinor: 100, effectiveFrom: new Date("2026-06-01T00:00:00Z") }, { allowPastStart: true });
    expect([v1.version, v2.version]).toEqual([1, 2]);
    expect((await quoteFee(db, "payment_processing", "sandbox", 40_000, new Date("2026-03-01T00:00:00Z")))!).toMatchObject({ feeMinor: 1_100, version: 1 });
    expect((await quoteFee(db, "payment_processing", "sandbox", 40_000, new Date("2026-07-01T00:00:00Z")))!).toMatchObject({ feeMinor: 900, version: 2 });
    expect(await quoteFee(db, "payment_processing", "sandbox", 40_000, new Date("2025-01-01T00:00:00Z"))).toBeNull();
    expect(await code(db.update(feeSchedules).set({ bps: 1 }).where(eq(feeSchedules.id, v2.id)))).toMatch(/KREDI_IMMUTABLE/);
    expect(await code(db.delete(feeSchedules).where(eq(feeSchedules.id, v1.id)))).toMatch(/KREDI_IMMUTABLE/);
    // A start in the past is refused through the service (no retroactive price change).
    expect(await code(createFeeSchedule(db, null, { feeType: "payment_processing", provider: "sandbox", method: "bps", bps: 1, effectiveFrom: new Date("2026-07-01T00:00:00Z") }))).toBe("VALIDATION");
  });

  it("finance.configure is required (finance_admin yes, operations_admin no)", async () => {
    const ops = await adminSession(db, "operations_admin", { stepUp: true });
    expect(await code(createFeeSchedule(db, ops.actor, { feeType: "platform", provider: null, method: "bps", bps: 10, effectiveFrom: new Date(Date.now() + 3_600_000) }))).toBe("FORBIDDEN");
    const fin = await adminSession(db, "finance_admin", { stepUp: true });
    expect((await createFeeSchedule(db, fin.actor, { feeType: "platform", provider: null, method: "bps", bps: 10, effectiveFrom: new Date(Date.now() + 3_600_000) })).version).toBe(1);
  });
});

describe("state machines (§7)", () => {
  it("allow only documented moves; terminal states are terminal", () => {
    expect(canTransition(REFUND_TRANSITIONS, "requested", "approved")).toBe(true);
    expect(canTransition(REFUND_TRANSITIONS, "completed", "processing")).toBe(false);
    expect(canTransition(REFUND_TRANSITIONS, "failed", "completed")).toBe(false);
    expect(canTransition(SETTLEMENT_TRANSITIONS, "created", "settled")).toBe(false);
    expect(canTransition(SETTLEMENT_TRANSITIONS, "settled", "reversed")).toBe(true);
    expect(canTransition(RECONCILIATION_TRANSITIONS, "closed", "open")).toBe(false);
    expect(canTransition(EXCEPTION_TRANSITIONS, "resolved", "open")).toBe(false);
    expect(canTransition(EXCEPTION_TRANSITIONS, "waived", "resolved")).toBe(false);
    expect(canTransition(PERIOD_TRANSITIONS, "closed", "open")).toBe(false);
    for (const m of [REFUND_TRANSITIONS, SETTLEMENT_TRANSITIONS, RECONCILIATION_TRANSITIONS, EXCEPTION_TRANSITIONS, PERIOD_TRANSITIONS] as Record<string, readonly string[]>[]) {
      for (const targets of Object.values(m)) for (const to of targets) expect(Object.keys(m)).toContain(to);
    }
    expect(() => assertTransition(SETTLEMENT_TRANSITIONS, "created", "settled", "batch")).toThrow(AppError);
  });
});

describe("central idempotency (§11)", () => {
  it("same key + same payload → one effect, replayed; different payload → IDEMPOTENCY_MISMATCH; 30 concurrent → one run", async () => {
    let runs = 0;
    const work = async () => {
      runs++;
      await new Promise((r) => setTimeout(r, 20));
      return { reference: "X-1", value: 42 };
    };
    const s = { scope: "admin", operation: "test_op", key: "key-0001" };
    const a = await idempotent(db, s, { amount: 5 }, work);
    const b = await idempotent(db, s, { amount: 5 }, work);
    expect([a.replayed, b.replayed, b.value, runs]).toEqual([false, true, 42, 1]);
    expect(await code(idempotent(db, s, { amount: 6 }, work))).toBe("IDEMPOTENCY_MISMATCH");
    expect(requestHash({ b: 1, a: [2, { d: 1, c: 2 }] })).toBe(requestHash({ a: [2, { c: 2, d: 1 }], b: 1 }));

    runs = 0;
    const c = { scope: "admin", operation: "test_op", key: "key-0002" };
    const res = await Promise.allSettled(Array.from({ length: 30 }, () => idempotent(db, c, { amount: 7 }, work)));
    expect(runs).toBe(1);
    const ok = res.filter((r) => r.status === "fulfilled");
    expect(ok.length).toBeGreaterThanOrEqual(1);
    expect(res.filter((r) => r.status === "rejected").every((r) => (r as PromiseRejectedResult).reason.code === "CONFLICT")).toBe(true);
    // After completion every retry gets the stored result.
    expect((await idempotent(db, c, { amount: 7 }, work)).replayed).toBe(true);
    expect(runs).toBe(1);
  });

  it("a failed run can be retried with the same key; the failure is recorded", async () => {
    let n = 0;
    const s = { scope: "admin", operation: "flaky", key: "key-0003" };
    expect(await code(idempotent(db, s, {}, async () => (n++, Promise.reject(new AppError("PAYMENT_PROVIDER_ERROR")))))).toBe("PAYMENT_PROVIDER_ERROR");
    const [rec] = await db.select().from(idempotencyRecords).where(eq(idempotencyRecords.key, "key-0003"));
    expect(rec!.status).toBe("failed");
    expect((await idempotent(db, s, {}, async () => (n++, { reference: "OK" }))).reference).toBe("OK");
    expect(n).toBe(2);
  });
});

describe("double-entry clearing journal (§8, §25)", () => {
  const merchantLines = (merchantId: string, amount: number): Line[] => [
    { account: { kind: "provider_receivable" as const, merchantId, provider: "sandbox" }, side: "debit" as const, amountMinor: amount },
    { account: { kind: "merchant_collections" as const, merchantId }, side: "credit" as const, amountMinor: amount },
  ];

  it("balanced entries post once per dedupe key; unbalanced entries are refused by the service AND by the database at commit", async () => {
    const { ctx } = await merchantWithShop(db, "J", null);
    const m = ctx.shop.merchantId;
    const a = await db.transaction((tx) => postEntry(tx, { dedupeKey: "t:1", sourceType: "payment", sourceId: "p1", description: "x", lines: merchantLines(m, 5_000) }));
    const b = await db.transaction((tx) => postEntry(tx, { dedupeKey: "t:1", sourceType: "payment", sourceId: "p1", description: "x", lines: merchantLines(m, 5_000) }));
    expect([a.created, b.created, a.id === b.id]).toEqual([true, false, true]);
    expect(await code(db.transaction((tx) => postEntry(tx, { dedupeKey: "t:2", sourceType: "payment", sourceId: "p2", description: "x", lines: [merchantLines(m, 5_000)[0]!, { ...merchantLines(m, 4_999)[1]! }] })))).toBe("VALIDATION");
    // Bypass the service: insert an unbalanced entry directly → the deferred constraint trigger rejects the COMMIT.
    const accountId = ((await db.execute(sql`select id from accounting_accounts limit 1`)) as unknown as { rows: { id: string }[] }).rows[0]!.id;
    const bad = await code(
      db.transaction(async (tx) => {
        const [e] = await tx.insert(journalEntries).values({ reference: "JE-BAD00001", dedupeKey: "t:bad", sourceType: "payment", sourceId: "x", description: "bad" }).returning();
        await tx.insert(journalLines).values({ entryId: e!.id, accountId, side: "debit", amountMinor: 100 });
      }),
    );
    expect(bad).toMatch(/KREDI_UNBALANCED_JOURNAL/);
    expect((await db.select().from(journalEntries).where(eq(journalEntries.dedupeKey, "t:bad"))).length).toBe(0);
    // Immutable.
    expect(await code(db.update(journalLines).set({ amountMinor: 1 }).where(sql`true`))).toMatch(/KREDI_IMMUTABLE/);
    expect(await code(db.delete(journalEntries).where(sql`true`))).toMatch(/KREDI_IMMUTABLE/);
  });

  it("a correction is a reversal entry (sides swapped), at most once; the trial balance stays balanced", async () => {
    const { ctx } = await merchantWithShop(db, "J", null);
    const fin = await adminSession(db, "finance_admin");
    const e = await db.transaction((tx) => postEntry(tx, { dedupeKey: "t:3", sourceType: "payment", sourceId: "p3", description: "x", lines: merchantLines(ctx.shop.merchantId, 7_000) }));
    const r = await reverseEntry(db, fin.actor, e.id, "posted against the wrong payment");
    expect(r.created).toBe(true);
    expect(await code(reverseEntry(db, fin.actor, e.id, "again, should be refused"))).toBe("ALREADY_REVERSED");
    const tb = await trialBalance(db, { merchantId: ctx.shop.merchantId });
    expect(tb.balanced).toBe(true);
    expect(tb.accounts.every((a) => a.balanceMinor === 0)).toBe(true);
  });

  it("property: 300 random balanced entries across 5 merchants → Σ debits = Σ credits globally and per account pair", async () => {
    const ms = await Promise.all(Array.from({ length: 5 }, (_, i) => merchantWithShop(db, `M${i}`, null)));
    const r = rng(2026);
    let expectedReceivable = 0;
    await db.transaction(async (tx) => {
      for (let i = 0; i < 300; i++) {
        const m = ms[Math.floor(r() * ms.length)]!.ctx.shop.merchantId;
        const amount = 1 + Math.floor(r() * 500_000);
        const fee = Math.floor(amount * 0.03);
        const lines: Line[] = [...merchantLines(m, amount)];
        if (fee > 0)
          lines.push({ account: { kind: "provider_fees", merchantId: m, provider: "sandbox" } as never, side: "debit", amountMinor: fee }, { account: { kind: "provider_receivable", merchantId: m, provider: "sandbox" }, side: "credit", amountMinor: fee });
        expectedReceivable += amount - fee;
        await postEntry(tx, { dedupeKey: `prop:${i}`, sourceType: "payment", sourceId: `p${i}`, description: "prop", lines });
      }
    });
    const tb = await trialBalance(db);
    expect(tb.balanced).toBe(true);
    expect(tb.accounts.filter((a) => a.kind === "provider_receivable").reduce((s, a) => s + a.balanceMinor, 0)).toBe(expectedReceivable);
    const [{ n }] = ((await db.execute(sql`select count(*)::int n from (select entry_id from journal_lines group by entry_id having sum(case when side='debit' then amount_minor else -amount_minor end) <> 0) x`)) as unknown as { rows: { n: number }[] }).rows as [{ n: number }];
    expect(n).toBe(0);
  });

  it("period close: closing blocks postings into that month; close records evidence; a closed period never reopens", async () => {
    const { ctx } = await merchantWithShop(db, "P", null);
    const fin = await adminSession(db, "finance_admin", { stepUp: true });
    const last = new Date();
    last.setUTCDate(1);
    last.setUTCMonth(last.getUTCMonth() - 1);
    const period = last.toISOString().slice(0, 7);
    await startPeriodClose(db, fin.actor, period);
    const inPeriod = new Date(`${period}-15T12:00:00Z`);
    const blocked = await code(
      db.transaction(async (tx) => {
        const [e] = await tx.insert(journalEntries).values({ reference: "JE-PER00001", dedupeKey: "t:period", sourceType: "payment", sourceId: "x", description: "late", postedAt: inPeriod }).returning();
        return e;
      }),
    );
    expect(blocked).toMatch(/KREDI_PERIOD_CLOSED/);
    // Postings for the current month are unaffected.
    expect((await db.transaction((tx) => postEntry(tx, { dedupeKey: "t:now", sourceType: "payment", sourceId: "n", description: "now", lines: merchantLines(ctx.shop.merchantId, 100) }))).created).toBe(true);
    const closed = await closePeriod(db, fin.actor, period);
    // Evidence covers entries up to the period's end: the entry posted this month is not part of it.
    expect(closed.evidence).toMatchObject({ entriesInPeriod: 0, totalDebits: 0, totalCredits: 0, openHighExceptions: 0 });
    expect(await code(closePeriod(db, fin.actor, period))).toBe("INVALID_STATE");
    const thisMonth = new Date().toISOString().slice(0, 7);
    expect(await code(startPeriodClose(db, fin.actor, thisMonth))).toBe("VALIDATION");
  });
});

describe("helpers", () => {
  it("op ids are uuids", () => expect(op()).toMatch(/^[0-9a-f-]{36}$/));
});
