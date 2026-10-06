import { mkdirSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { getDb, type Db } from "@/server/db/client";
import { ledgerTransactions, paymentAttempts, paymentRefunds, payments, sandboxProviderPayments, settlementBatches } from "@/server/db/schema";
import { setPaymentProviderForTests } from "@/integrations/payments/provider";
import { SandboxProvider, sandboxComplete } from "@/integrations/payments/sandbox";
import { initiatePayment, refundPayment } from "@/server/domain/payments";
import { postCredit } from "@/server/domain/ledger";
import { runPaymentReconciliation } from "@/server/finance/reconciliation";
import { importSettlements, postPaymentJournal } from "@/server/finance/settlement";
import { trialBalance } from "@/server/finance/journal";
import { runIntegrityChecks } from "@/server/integrity/checks";
import { flag } from "../phase12/world";
import { actorFor, customerIn, merchantWithShop, nextPhone } from "../helpers";
import { deliver, sandboxFeeSchedule, utcDay } from "./world";

/**
 * Phase 17 §54–§55 on REAL PostgreSQL (disposable database, sandbox provider):
 *   DATABASE_URL=postgres://…/kredi_fin PG_LOAD=1 KREDI_DB_POOL_MAX=20 npx vitest run tests/phase17/pg.finance.test.ts
 * 2 000 online payments through the real path (initiate → sandbox → signed
 * webhook → verification → ledger), duplicate-webhook and concurrent-refund
 * storms, then journal, reconciliation and settlement at that size, with
 * every invariant checked afterwards.
 */
const run = process.env.PG_LOAD === "1" && process.env.DATABASE_URL ? describe : describe.skip;
const SHOPS = 40;
const ACCOUNTS_PER_SHOP = 10;
const PAYMENTS = 2_000;
const CONCURRENCY = 50;

let db: Db;
const results: Record<string, unknown> = {};
const pct = (a: number[], p: number) => (a.length ? Math.round([...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(p * a.length))]! * 10) / 10 : null);
const stats = (a: number[]) => ({ n: a.length, p50: pct(a, 0.5), p95: pct(a, 0.95), p99: pct(a, 0.99), max: pct(a, 1) });
async function pool<T>(items: T[], n: number, fn: (x: T) => Promise<void>) {
  const q = [...items];
  await Promise.all(Array.from({ length: n }, async () => {
    for (let x = q.shift(); x !== undefined; x = q.shift()) await fn(x);
  }));
}
interface Acct { accountId: string; customer: Awaited<ReturnType<typeof actorFor>> }
const accounts: Acct[] = [];
let firstShop: Awaited<ReturnType<typeof merchantWithShop>>;

run("Phase 17 finance on PostgreSQL (PG_LOAD=1)", () => {
  beforeAll(async () => {
    db = await getDb();
    const [{ n }] = ((await db.execute(sql`select count(*)::int n from payments`)) as unknown as { rows: { n: number }[] }).rows as [{ n: number }];
    if (n !== 0) throw new Error("needs an empty, migrated database");
    setPaymentProviderForTests(new SandboxProvider());
    await flag(db, "finance_infrastructure", true);
    await sandboxFeeSchedule(db);
    for (let s = 0; s < SHOPS; s++) {
      const shop = await merchantWithShop(db, `Fin ${s}`, null);
      if (s === 0) firstShop = shop;
      for (let i = 0; i < ACCOUNTS_PER_SHOP; i++) {
        const phone = nextPhone();
        const acc = await customerIn(db, shop.ctx, { phone });
        await postCredit(db, shop.ctx, acc.id, { amountMinor: 900_000, operationId: randomUUID(), overrideLimit: false, notify: false });
        accounts.push({ accountId: acc.id, customer: await actorFor(db, phone) });
      }
    }
  }, 1_800_000);

  it("2 000 online payments end to end with 50 in parallel: latency, one ledger row each", { timeout: 1_800_000 }, async () => {
    const init: number[] = [];
    const hook: number[] = [];
    const t = performance.now();
    await pool(Array.from({ length: PAYMENTS }, (_, i) => i), CONCURRENCY, async (i) => {
      const a = accounts[i % accounts.length]!;
      let t0 = performance.now();
      const v = await initiatePayment(db, a.customer, { accountId: a.accountId, amountMinor: 1_000 + (i % 97) * 37, idempotencyKey: randomUUID() });
      init.push(performance.now() - t0);
      const [att] = await db.select().from(paymentAttempts).where(eq(paymentAttempts.paymentId, v.id));
      const done = (await sandboxComplete(att!.providerReference!, "succeeded"))!;
      t0 = performance.now();
      const d = await deliver(done.body, done.signature);
      hook.push(performance.now() - t0);
      if (d.json.outcome !== "accepted") throw new Error(`webhook ${d.json.outcome}`);
    });
    const wall = performance.now() - t;
    const [c] = ((await db.execute(sql`select count(*) filter (where status = 'succeeded')::int ok, count(*) filter (where ledger_status = 'posted')::int posted, (select count(*) from ledger_transactions where source = 'payment_provider')::int rows from payments`)) as unknown as { rows: { ok: number; posted: number; rows: number }[] }).rows;
    results.payments = { count: PAYMENTS, concurrency: CONCURRENCY, wallMs: Math.round(wall), throughputPerSec: Math.round((PAYMENTS / wall) * 10_000) / 10, initiateMs: stats(init), webhookVerifyAndPostMs: stats(hook), succeeded: c!.ok, posted: c!.posted, ledgerRows: c!.rows };
    expect([c!.ok, c!.posted, c!.rows]).toEqual([PAYMENTS, PAYMENTS, PAYMENTS]);
  });

  it("duplicate webhook storm (100 × the same event) and concurrent refunds (20 × one payment): one effect each", { timeout: 600_000 }, async () => {
    const a = accounts[0]!;
    const v = await initiatePayment(db, a.customer, { accountId: a.accountId, amountMinor: 7_777, idempotencyKey: randomUUID() });
    const [att] = await db.select().from(paymentAttempts).where(eq(paymentAttempts.paymentId, v.id));
    const done = (await sandboxComplete(att!.providerReference!, "succeeded"))!;
    const outcomes = await Promise.all(Array.from({ length: 100 }, () => deliver(done.body, done.signature)));
    const rows = await db.select().from(ledgerTransactions).where(eq(ledgerTransactions.clientOperationId, v.id));
    const refunds = await Promise.allSettled(Array.from({ length: 20 }, () => refundPayment(db, firstShop.ctx, v.id)));
    const [p] = await db.select().from(payments).where(eq(payments.id, v.id));
    const rr = await db.select().from(paymentRefunds).where(eq(paymentRefunds.paymentId, v.id));
    const reversals = await db.select().from(ledgerTransactions).where(eq(ledgerTransactions.reversesTransactionId, p!.ledgerTransactionId!));
    const [sbx] = await db.select().from(sandboxProviderPayments).where(eq(sandboxProviderPayments.reference, att!.providerReference!));
    results.duplicateWebhooks = { sent: 100, outcomes: outcomes.reduce<Record<string, number>>((m, o) => ((m[o.json.outcome] = (m[o.json.outcome] ?? 0) + 1), m), {}), ledgerRows: rows.length };
    results.concurrentRefunds = { requests: 20, fulfilled: refunds.filter((r) => r.status === "fulfilled").length, refundRows: rr.length, completed: rr.filter((r) => r.status === "completed").length, reversals: reversals.length, providerRefundedMinor: sbx!.refundedMinor, paymentStatus: p!.status };
    expect(rows).toHaveLength(1);
    expect(rr.filter((r) => r.status === "completed")).toHaveLength(1);
    expect(reversals).toHaveLength(1);
    expect(sbx!.refundedMinor).toBe(7_777);
  });

  it("journal, reconciliation and settlement at 2 000 payments; invariants after", { timeout: 1_800_000 }, async () => {
    // Provider capture and KREDI confirmation moved to yesterday (fixture), so yesterday's window and today's settlement hold them all.
    const y = new Date(utcDay(-1).getTime() + 12 * 3_600_000).toISOString();
    await db.execute(sql`update sandbox_provider_payments set created_at = ${y}::timestamptz, refunded_at = case when refunded_at is null then null else ${y}::timestamptz end`);
    await db.execute(sql`update payments set succeeded_at = ${y}::timestamptz where succeeded_at is not null`);
    await db.execute(sql`update payment_refunds set completed_at = ${y}::timestamptz where completed_at is not null`);
    let t = performance.now();
    const j = await postPaymentJournal(db, 5_000);
    results.journal = { ms: Math.round(performance.now() - t), ...j };
    t = performance.now();
    const r = await runPaymentReconciliation(db, null, { windowStart: utcDay(-1), windowEnd: utcDay(0) });
    results.reconciliation = { ms: Math.round(performance.now() - t), status: r.status, kredi: r.kredi, provider: r.provider, matched: r.matched, exceptions: r.exceptions, differenceMinor: r.differenceMinor };
    t = performance.now();
    const s = await importSettlements(db, utcDay(0), utcDay(1));
    const [b] = await db.select().from(settlementBatches);
    results.settlement = { ms: Math.round(performance.now() - t), reports: "reports" in s ? s.reports : 0, items: b?.itemCount, gross: b?.grossMinor, fees: b?.feesMinor, net: b?.netMinor, status: b?.status, reconciliation: b?.reconciliationStatus };
    t = performance.now();
    const tb = await trialBalance(db);
    results.trialBalance = { ms: Math.round(performance.now() - t), balanced: tb.balanced, debits: tb.totalDebits, credits: tb.totalCredits, accounts: tb.accounts.length, openReceivable: tb.accounts.filter((a) => a.kind === "provider_receivable").reduce((x, a) => x + a.balanceMinor, 0) };
    t = performance.now();
    const integrity = await runIntegrityChecks(db);
    results.integrity = { ms: Math.round(performance.now() - t), newFindings: integrity.newFindings, checks: integrity.checks.length };
    expect([r.status, r.exceptions]).toEqual(["matched", 0]);
    expect(b?.reconciliationStatus).toBe("matched");
    expect(tb.balanced).toBe(true);
    expect(integrity.newFindings).toBe(0);
    mkdirSync("docs/perf", { recursive: true });
    const [ver] = ((await db.execute(sql`select version() v`)) as unknown as { rows: { v: string }[] }).rows;
    writeFileSync("docs/perf/phase17-finance.json", `${JSON.stringify({ measuredAt: new Date().toISOString(), environment: { postgres: ver!.v, node: process.version, poolMax: Number(process.env.KREDI_DB_POOL_MAX ?? 10), provider: "sandbox (in-database, no network)" }, ...results }, null, 2)}\n`);
  });
});
