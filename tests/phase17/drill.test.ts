import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import {
  adminApprovals,
  financialReconciliationRuns,
  idempotencyRecords,
  ledgerTransactions,
  paymentAttempts,
  paymentRefunds,
  payments,
  reconciliationExceptions,
  sandboxProviderPayments,
  settlementAdjustments,
  settlementBatches,
  settlementItems,
} from "@/server/db/schema";
import { setPaymentProviderForTests } from "@/integrations/payments/provider";
import { SandboxProvider, sandboxBackdate, sandboxComplete, sandboxForeignCapture, sandboxState, signSandboxWebhook } from "@/integrations/payments/sandbox";
import { initiatePayment, processOpenRefunds, recoverUnpostedPayments, refundPayment } from "@/server/domain/payments";
import { requestCorrection, recoverExecutingCorrections, approveCorrection } from "@/server/admin/transactions";
import { POST as syncRoute } from "@/app/api/sync/route";
import { POST as adjustmentRoute } from "@/app/api/admin/finance/adjustments/route";
import { POST as approvalRoute } from "@/app/api/admin/finance/approvals/[id]/route";
import { POST as periodsRoute } from "@/app/api/admin/finance/periods/route";
import { runPaymentReconciliation, closeRun, importStatement } from "@/server/finance/reconciliation";
import { importSettlement, importSettlements, detectDelayedSettlements, postPaymentJournal, requestAdjustment, decideAdjustment, recoverExecutingAdjustments } from "@/server/finance/settlement";
import { moveException, decideWaiver } from "@/server/finance/exceptions";
import { trialBalance } from "@/server/finance/journal";
import { financialReport } from "@/server/finance/reports";
import { moneyTrace } from "@/server/finance/trace";
import { runIntegrityChecks } from "@/server/integrity/checks";
import { AppError } from "@/server/errors";
import { flag } from "../phase12/world";
import { adminSession, call, freshDb, op, sessionCookieFor } from "../helpers";
import { confirmedAt, deliver, paidOnline, sandboxFeeSchedule, shopWithDebt, utcDay } from "./world";

/**
 * Phase 17 §52: the complete synthetic money path, then each failure mode.
 * Sandbox provider only (no real money exists anywhere in this suite).
 */
let db: Db;
beforeEach(async () => {
  db = await freshDb();
  sandboxState.reset();
  setPaymentProviderForTests(new SandboxProvider());
  await flag(db, "finance_infrastructure", true);
  await sandboxFeeSchedule(db);
});
afterEach(() => {
  setPaymentProviderForTests(undefined);
  sandboxState.reset();
});

const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return "OK";
  } catch (e) {
    return e instanceof AppError ? e.code : String((e as { cause?: { message?: string } }).cause?.message ?? (e as Error).message);
  }
};
const yesterdayNoon = () => new Date(utcDay(-1).getTime() + 12 * 3_600_000);
const window = () => ({ windowStart: utcDay(-1), windowEnd: utcDay(0) });
const openExceptions = async (type?: string) =>
  (await db.select().from(reconciliationExceptions)).filter((x) => ["open", "investigating", "escalated"].includes(x.status) && (!type || x.type === type));

/** A verified online payment whose provider capture and KREDI confirmation happened yesterday. */
async function yesterdaysPayment(w: Awaited<ReturnType<typeof shopWithDebt>>, amount: number) {
  const r = await paidOnline(db, w, amount);
  await sandboxBackdate(r.payment.providerReference!, yesterdayNoon());
  await confirmedAt(db, r.payment.id, yesterdayNoon());
  return r;
}

describe("financial drill: customer → credit → payment → provider → webhook → ledger → settlement → reconciliation → report (§52–§53)", () => {
  it("every stage verified, money traceable end to end, all invariants hold", async () => {
    const w = await shopWithDebt(db, "Drill", 100_000);
    const { payment, delivery } = await yesterdaysPayment(w, 40_000);
    expect(delivery.json.outcome).toBe("accepted");
    expect([payment.status, payment.ledgerStatus]).toEqual(["succeeded", "posted"]);
    const [ltx] = await db.select().from(ledgerTransactions).where(eq(ledgerTransactions.id, payment.ledgerTransactionId!));
    expect([ltx!.type, ltx!.amountMinor, ltx!.balanceAfterMinor, ltx!.source]).toEqual(["payment", 40_000, 60_000, "payment_provider"]);

    expect((await postPaymentJournal(db)).posted).toBe(1);
    const rec = await runPaymentReconciliation(db, null, window());
    expect([rec.status, rec.matched, rec.exceptions, rec.differenceMinor]).toEqual(["matched", 1, 0, 0]);

    const s = await importSettlements(db, utcDay(0), utcDay(1));
    if (!("results" in s)) throw new Error("settlement not configured");
    expect(s.reports).toBe(1);
    const [batch] = await db.select().from(settlementBatches);
    expect([batch!.status, batch!.reconciliationStatus, batch!.grossMinor, batch!.feesMinor, batch!.netMinor, batch!.itemCount]).toEqual(["settled", "matched", 40_000, 1_100, 38_900, 1]);
    const [item] = await db.select().from(settlementItems);
    expect([item!.paymentId, item!.shopId, item!.expectedFeeMinor, item!.feeScheduleVersion]).toEqual([payment.id, w.shop.ctx.shop.id, 1_100, 1]);

    // Clearing journal: captured 40 000, fee 1 100, paid out 38 900 → nothing left owed for this payment.
    const tb = await trialBalance(db, { merchantId: w.shop.ctx.shop.merchantId });
    expect(tb.balanced).toBe(true);
    const bal = Object.fromEntries(tb.accounts.map((a) => [a.kind, a.balanceMinor]));
    expect(bal).toEqual({ merchant_collections: -40_000, merchant_settled_funds: 38_900, provider_fees: 1_100, provider_receivable: 0 });

    const fin = await adminSession(db, "finance_admin");
    const report = await financialReport(db, fin.actor, { from: utcDay(-2), to: utcDay(2), merchantId: w.shop.ctx.shop.merchantId });
    expect(report.sections.creditLedger.outstandingMinor).toBe(60_000);
    expect(report.sections.paymentProcessing.verifiedMinor).toBe(40_000);
    expect(report.sections.settlement.batches[0]).toMatchObject({ status: "settled", grossMinor: 40_000, feeMinor: 1_100, netMinor: 38_900 });
    expect(report.sections.settlement.openReceivable[0]!.openReceivableMinor).toBe(0);
    expect(report.sections.platformBilling.revenueMinor).toBeNull();

    const trace = await moneyTrace(db, fin.actor, payment.id);
    expect(trace.domains.creditLedger!.reference).toBe(ltx!.reference);
    expect(trace.domains.providerProcessing!.statement.map((l) => l.kind)).toEqual(["payment"]);
    expect(trace.domains.settlement[0]!.batch.reference).toBe(batch!.reference);
    expect(trace.domains.reconciliation.matches[0]!.result).toBe("matched");
    expect(trace.domains.clearingJournal.length).toBeGreaterThanOrEqual(6); // 3 entries × 2 lines
    expect(trace.domainEvents.some((e) => e.type === "DigitalPaymentSucceeded")).toBe(true);
    // Trace by the other handles reaches the same payment.
    expect((await moneyTrace(db, fin.actor, payment.providerReference!)).domains.providerProcessing!.payment.id).toBe(payment.id);
    expect((await moneyTrace(db, fin.actor, ltx!.reference)).domains.providerProcessing!.payment.id).toBe(payment.id);

    expect((await runIntegrityChecks(db)).newFindings).toBe(0);
    // Re-running everything changes nothing (idempotent jobs).
    expect((await postPaymentJournal(db)).posted).toBe(0);
    const again = await importSettlements(db, utcDay(0), utcDay(1));
    expect("results" in again && (again.results![0] as { replayed?: boolean }).replayed).toBe(true);
    expect((await db.select().from(settlementBatches)).length).toBe(1);
  });
});

describe("failure scenarios (§52)", () => {
  it("duplicate and replayed webhooks: one ledger effect; forged or stale webhooks rejected", async () => {
    const w = await shopWithDebt(db);
    const { payment, done } = await paidOnline(db, w, 10_000);
    expect((await deliver(done.body, done.signature)).json.outcome).toBe("duplicate");
    expect((await deliver(done.body, "t=1,v1=00")).status).toBe(401);
    const old = signSandboxWebhook(done.body, new Date(Date.now() - 10 * 60_000));
    expect((await deliver(done.body, old)).status).toBe(401);
    const rows = await db.select().from(ledgerTransactions).where(eq(ledgerTransactions.clientOperationId, payment.id));
    expect(rows).toHaveLength(1);
  });

  it("process died between provider confirmation and ledger posting: recovery posts exactly once", async () => {
    const w = await shopWithDebt(db);
    const view = await initiatePayment(db, w.customer, { accountId: w.account.id, amountMinor: 15_000, idempotencyKey: op() });
    const [attempt] = await db.select().from(paymentAttempts).where(eq(paymentAttempts.paymentId, view.id));
    await sandboxComplete(attempt!.providerReference!, "succeeded");
    // The state change committed, the ledger step never ran (crash).
    await db.update(payments).set({ status: "succeeded", providerReference: attempt!.providerReference, succeededAt: new Date(Date.now() - 600_000), updatedAt: new Date(Date.now() - 600_000) }).where(eq(payments.id, view.id));
    expect((await runIntegrityChecks(db)).newFindings).toBe(0); // within the 1 h window: not yet a finding
    const r1 = await recoverUnpostedPayments(db);
    const r2 = await recoverUnpostedPayments(db);
    expect([r1.recovered, r2.recovered]).toEqual([1, 0]);
    expect(await db.select().from(ledgerTransactions).where(eq(ledgerTransactions.clientOperationId, view.id))).toHaveLength(1);
  });

  it("refund: provider pending/timeout → stays processing; completed later by the job with the SAME key: one provider refund, one reversal", async () => {
    const w = await shopWithDebt(db);
    const { payment } = await paidOnline(db, w, 20_000);
    sandboxState.refundMode = "pending";
    expect((await refundPayment(db, w.shop.ctx, payment.id)).status).toBe("pending");
    const [r] = await db.select().from(paymentRefunds).where(eq(paymentRefunds.paymentId, payment.id));
    expect(r!.status).toBe("processing");
    expect(await db.select().from(ledgerTransactions).where(eq(ledgerTransactions.reversesTransactionId, payment.ledgerTransactionId!))).toHaveLength(0);
    sandboxState.refundMode = "succeed";
    expect((await processOpenRefunds(db, { olderThanMs: 0 })).completed).toBe(1);
    expect((await processOpenRefunds(db, { olderThanMs: 0 })).checked).toBe(0);
    const [done] = await db.select().from(paymentRefunds).where(eq(paymentRefunds.id, r!.id));
    expect(done!.status).toBe("completed");
    expect(await db.select().from(ledgerTransactions).where(eq(ledgerTransactions.reversesTransactionId, payment.ledgerTransactionId!))).toHaveLength(1);
    const [sbx] = await db.select().from(sandboxProviderPayments).where(eq(sandboxProviderPayments.reference, payment.providerReference!));
    expect(sbx!.refundedMinor).toBe(20_000); // refunded once at the provider
    expect((await db.select().from(payments).where(eq(payments.id, payment.id)))[0]!.status).toBe("refunded");
  });

  it("refund refused by the provider is KEPT as failed (history), and a new request is possible; concurrent requests make one refund", async () => {
    const w = await shopWithDebt(db);
    const { payment } = await paidOnline(db, w, 20_000);
    sandboxState.refundMode = "fail";
    expect(await code(refundPayment(db, w.shop.ctx, payment.id))).toBe("PAYMENT_PROVIDER_ERROR");
    expect(await code(db.delete(paymentRefunds).where(eq(paymentRefunds.paymentId, payment.id)))).toMatch(/KREDI_IMMUTABLE/);
    sandboxState.refundMode = "succeed";
    const res = await Promise.allSettled(Array.from({ length: 10 }, () => refundPayment(db, w.shop.ctx, payment.id)));
    expect(res.filter((r) => r.status === "fulfilled").length).toBeGreaterThanOrEqual(1);
    const rows = await db.select().from(paymentRefunds).where(eq(paymentRefunds.paymentId, payment.id));
    expect(rows.map((r) => r.status).sort()).toEqual(["completed", "failed"]);
    expect(await db.select().from(ledgerTransactions).where(eq(ledgerTransactions.reversesTransactionId, payment.ledgerTransactionId!))).toHaveLength(1);
    // Another merchant cannot refund it.
    const other = await shopWithDebt(db, "Other");
    expect(await code(refundPayment(db, other.shop.ctx, payment.id))).toBe("NOT_FOUND");
  });

  it("admin correction interrupted after approval: recovered with the same key, exactly one reversal", async () => {
    const w = await shopWithDebt(db);
    const [credit] = await db.select().from(ledgerTransactions).where(eq(ledgerTransactions.accountId, w.account.id));
    const a = await adminSession(db, "finance_admin", { stepUp: true });
    const b = await adminSession(db, "finance_admin", { stepUp: true });
    const req = await requestCorrection(db, a.actor, credit!.id, { kind: "duplicate", reason: "entered twice by staff" });
    await db.update(adminApprovals).set({ status: "executing", decidedBy: b.actor.userId, decidedAt: new Date(Date.now() - 600_000) }).where(eq(adminApprovals.id, req.id));
    expect((await recoverExecutingCorrections(db)).recovered).toBe(1);
    expect((await recoverExecutingCorrections(db)).checked).toBe(0);
    expect(await code(approveCorrection(db, b.actor, req.id))).toBe("CONFLICT");
    expect(await db.select().from(ledgerTransactions).where(eq(ledgerTransactions.reversesTransactionId, credit!.id))).toHaveLength(1);
  });

  it("provider outage during reconciliation: the run fails cleanly, nothing is recorded", async () => {
    setPaymentProviderForTests({ ...new SandboxProvider(), name: "sandbox", testMode: true, createPayment: async () => { throw new Error("down"); }, getPayment: async () => null, parseWebhook: () => ({ ok: false, reason: "malformed" }), listTransactions: async () => { throw new Error("provider down"); } });
    expect(await code(runPaymentReconciliation(db, null, window()))).not.toBe("OK");
    expect(await db.select().from(financialReconciliationRuns)).toHaveLength(0);
  });

  it("database failure inside a settlement import rolls everything back; the corrected report then imports", async () => {
    const w = await shopWithDebt(db);
    const { payment } = await yesterdaysPayment(w, 10_000);
    // Totals add up, but one item breaks a database rule (payment with a negative gross) → the transaction aborts.
    const bad = { settlementRef: "SBXS_BROKEN", settlementDate: utcDay(0).toISOString().slice(0, 10), currency: "MAD", grossMinor: 0, feesMinor: 0, adjustmentsMinor: 0, netMinor: 0, status: "paid" as const, items: [{ providerTxnId: "a", kind: "payment" as const, providerReference: payment.providerReference, grossMinor: 10_000, feeMinor: 0 }, { providerTxnId: "b", kind: "payment" as const, providerReference: payment.providerReference, grossMinor: -10_000, feeMinor: 0 }] };
    expect(await code(importSettlement(db, "sandbox", bad))).toMatch(/settlement_items_sign_chk|violates/);
    expect(await db.select().from(settlementBatches)).toHaveLength(0);
    expect(await db.select().from(settlementItems)).toHaveLength(0);
    const [idem] = await db.select().from(idempotencyRecords).where(eq(idempotencyRecords.key, "sandbox:SBXS_BROKEN"));
    expect(idem!.status).toBe("failed");
    const s = await importSettlements(db, utcDay(0), utcDay(1));
    expect("results" in s && s.results!.length).toBe(1);
  });

  it("offline sync: a replayed batch posts once; the server decides", async () => {
    const w = await shopWithDebt(db);
    const cookie = await sessionCookieFor(db, w.shop.ctx.userId);
    const body = { protocol: 2, shopId: w.shop.ctx.shop.id, deviceId: "device-drill-01", operations: [{ kind: "credit", accountId: w.account.id, body: { amountMinor: 1_234, operationId: op(), overrideLimit: false, notify: false } }] };
    const a = await call(syncRoute, { body, cookie });
    const b = await call(syncRoute, { body, cookie });
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(await db.select().from(ledgerTransactions).where(and(eq(ledgerTransactions.accountId, w.account.id), eq(ledgerTransactions.amountMinor, 1_234)))).toHaveLength(1);
  });
});

describe("reconciliation exceptions: every disagreement is recorded, nothing is fixed (§14–§16)", () => {
  it("amount mismatch, unknown capture, unexpected refund, status mismatch, missing at provider", async () => {
    const w = await shopWithDebt(db, "Recon", 500_000);
    const a = await yesterdaysPayment(w, 10_000); // amount will be changed at the provider
    const b = await yesterdaysPayment(w, 11_000); // refunded at the provider behind KREDI's back
    const c = await yesterdaysPayment(w, 12_000); // provider record vanishes
    const failed = await paidOnline(db, w, 13_000, "failed"); // KREDI says failed, provider later says captured
    await db.update(sandboxProviderPayments).set({ amountMinor: 10_500 }).where(eq(sandboxProviderPayments.reference, a.payment.providerReference!));
    const [fatt] = await db.select().from(paymentAttempts).where(eq(paymentAttempts.paymentId, failed.payment.id));
    await db.update(sandboxProviderPayments).set({ status: "succeeded", createdAt: yesterdayNoon() }).where(eq(sandboxProviderPayments.reference, fatt!.providerReference!));
    await new SandboxProvider().refund(b.payment.providerReference!, 11_000, "rogue-refund");
    await db.update(sandboxProviderPayments).set({ refundedAt: yesterdayNoon() }).where(eq(sandboxProviderPayments.reference, b.payment.providerReference!));
    await db.delete(sandboxProviderPayments).where(eq(sandboxProviderPayments.reference, c.payment.providerReference!));
    await sandboxForeignCapture(9_999, yesterdayNoon());
    const before = await db.select().from(payments);

    const run = await runPaymentReconciliation(db, null, window());
    expect(run.status).toBe("exception");
    const types = (await openExceptions()).map((x) => x.type).sort();
    expect(types).toEqual(["amount_mismatch", "missing_at_provider", "missing_in_kredi", "status_mismatch", "unexpected_refund"]);
    const am = (await openExceptions("amount_mismatch"))[0]!;
    expect([am.amountMinor, am.expectedMinor, am.differenceMinor, am.severity]).toEqual([10_500, 10_000, 500, "critical"]);
    // Nothing was "fixed": KREDI payments are exactly as before.
    expect(await db.select().from(payments)).toEqual(before);
    // Re-running opens no duplicates.
    await runPaymentReconciliation(db, null, window());
    expect((await openExceptions()).length).toBe(5);
  });

  it("duplicate statement line with different content; fee mismatch; inconsistent settlement report; delayed settlement", async () => {
    await importStatement(db, "sandbox", [{ providerTxnId: "T1", kind: "payment", providerReference: "R1", amountMinor: 100, currency: "MAD", status: "succeeded", occurredAt: new Date().toISOString(), settlementReference: null }]);
    await importStatement(db, "sandbox", [{ providerTxnId: "T1", kind: "payment", providerReference: "R1", amountMinor: 900, currency: "MAD", status: "succeeded", occurredAt: new Date().toISOString(), settlementReference: null }]);
    expect((await openExceptions("duplicate_provider_txn")).length).toBe(1);

    const w = await shopWithDebt(db, "Fees", 500_000);
    await yesterdaysPayment(w, 40_000);
    sandboxState.feeBps = 300; // the provider charges 3 % instead of the contracted 2.5 %
    await importSettlements(db, utcDay(0), utcDay(1));
    const fee = (await openExceptions("fee_mismatch"))[0]!;
    expect([fee.amountMinor, fee.expectedMinor, fee.severity]).toEqual([1_300, 1_100, "medium"]);
    expect((await db.select().from(settlementBatches))[0]!.reconciliationStatus).toBe("exception");

    sandboxState.reset();
    const r = await importSettlement(db, "sandbox", { settlementRef: "SBXS_SKEW", settlementDate: "2026-01-02", currency: "MAD", grossMinor: 1_000, feesMinor: 10, adjustmentsMinor: 0, netMinor: 999, status: "paid", items: [{ providerTxnId: "x", kind: "payment", providerReference: null, grossMinor: 1_000, feeMinor: 10 }] });
    expect(r.imported).toBe(false);
    expect((await openExceptions("settlement_total_mismatch")).length).toBe(1);

    const d = await shopWithDebt(db, "Late", 500_000);
    const late = await paidOnline(db, d, 5_000);
    await confirmedAt(db, late.payment.id, new Date(Date.now() - 6 * 86_400_000));
    expect((await detectDelayedSettlements(db)).created).toBe(1);
  });

  it("exception lifecycle: written resolution required; large waivers need a different approver; exceptions are never deleted; the run closes when all are settled", async () => {
    const w = await shopWithDebt(db, "Life", 500_000);
    const a = await yesterdaysPayment(w, 300_000);
    // Difference 150 000 (1 500 MAD) > the default waiver threshold of 100 000 (1 000 MAD).
    await db.update(sandboxProviderPayments).set({ amountMinor: 150_000 }).where(eq(sandboxProviderPayments.reference, a.payment.providerReference!));
    const run = await runPaymentReconciliation(db, null, window());
    const [x] = await openExceptions("amount_mismatch");
    const f1 = await adminSession(db, "finance_admin", { stepUp: true });
    const f2 = await adminSession(db, "finance_admin", { stepUp: true });
    const support = await adminSession(db, "support_admin", { stepUp: true });
    expect(await code(moveException(db, support.actor, x!.reference, { to: "investigating" }))).toBe("FORBIDDEN");
    await moveException(db, f1.actor, x!.reference, { to: "investigating", note: "asked the provider" });
    expect(await code(moveException(db, f1.actor, x!.reference, { to: "resolved", resolution: "short" }))).toBe("VALIDATION");
    const waiver = await moveException(db, f1.actor, x!.reference, { to: "waived", resolution: "provider confirmed a partial capture; customer contacted" });
    expect(waiver.approvalRequired).toBe(true);
    expect(await code(decideWaiver(db, f1.actor, (waiver as { approvalId: string }).approvalId, "approve", "self"))).toBe("FORBIDDEN");
    expect(await code(closeRun(db, f1.actor, run.reference))).toBe("INVALID_STATE");
    const done = await decideWaiver(db, f2.actor, (waiver as { approvalId: string }).approvalId, "approve", "checked the provider statement");
    expect(done.status).toBe("waived");
    expect(await code(moveException(db, f1.actor, x!.reference, { to: "investigating" }))).toBe("INVALID_STATE");
    expect(await code(db.delete(reconciliationExceptions).where(eq(reconciliationExceptions.id, x!.id)))).toMatch(/KREDI_IMMUTABLE/);
    expect((await closeRun(db, f1.actor, run.reference)).status).toBe("closed");
    const events = ((await db.execute(sql`select to_status from reconciliation_exception_events where exception_id = ${x!.id} order by created_at`)) as unknown as { rows: { to_status: string }[] }).rows.map((r) => r.to_status);
    expect(events).toEqual(["open", "investigating", "investigating", "waived"]);
  });

  it("manual settlement adjustment: idempotent, four-eyes, balanced journal entry; never edits the batch", async () => {
    const w = await shopWithDebt(db, "Adj", 500_000);
    await yesterdaysPayment(w, 40_000);
    await importSettlements(db, utcDay(0), utcDay(1));
    const [batch] = await db.select().from(settlementBatches);
    const f1 = await adminSession(db, "finance_admin", { stepUp: true });
    const f2 = await adminSession(db, "finance_admin", { stepUp: true });
    const input = { batchReference: batch!.reference, merchantId: w.shop.ctx.shop.merchantId, amountMinor: -500, reason: "provider chargeback fee agreed by email", idempotencyKey: "adj-key-0001" };
    const r1 = await requestAdjustment(db, f1.actor, input);
    const r2 = await requestAdjustment(db, f1.actor, input);
    expect([r1.status, r2.replayed]).toEqual(["pending_approval", true]);
    expect(await code(requestAdjustment(db, f1.actor, { ...input, amountMinor: -600 }))).toBe("IDEMPOTENCY_MISMATCH");
    expect(await code(decideAdjustment(db, f1.actor, (r1 as { approvalId: string }).approvalId, "approve", "mine"))).toBe("FORBIDDEN");
    const posted = await decideAdjustment(db, f2.actor, (r1 as { approvalId: string }).approvalId, "approve", "evidence checked");
    expect(posted.status).toBe("posted");
    expect((await trialBalance(db)).balanced).toBe(true);
    const [after] = await db.select().from(settlementBatches);
    expect(after).toEqual(batch);
  });

  it("admin screen requests (direction, confirm, reason) through the API: adjustment, four-eyes approval, period close", async () => {
    const w = await shopWithDebt(db, "AdjUi", 500_000);
    await yesterdaysPayment(w, 40_000);
    await importSettlements(db, utcDay(0), utcDay(1));
    const [batch] = await db.select().from(settlementBatches);
    const f1 = await adminSession(db, "finance_admin", { stepUp: true });
    const f2 = await adminSession(db, "finance_admin", { stepUp: true });
    // Exactly what AdminAction sends: static body + fields (amount positive, direction) + reason + confirm.
    const body = { batchReference: batch!.reference, idempotencyKey: "adj:ui-0001", merchantId: w.shop.ctx.shop.merchantId, direction: "decrease", amountMinor: 700, evidence: "provider case 4411", reason: "provider kept a chargeback fee", confirm: true };
    expect((await call(adjustmentRoute, { cookie: f1.cookie, body: { ...body, amountMinor: -1, idempotencyKey: "adj:ui-bad" } })).json.error?.code).toBe("VALIDATION");
    const req = await call(adjustmentRoute, { cookie: f1.cookie, body });
    const reqData = req.json.data as { status: string; approvalId: string };
    expect([req.status, reqData.status]).toEqual([200, "pending_approval"]);
    const approved = await call(approvalRoute, { cookie: f2.cookie, params: { id: reqData.approvalId }, body: { kind: "settlement_adjustment", decision: "approve", note: "case checked", confirm: true } });
    expect([approved.status, (approved.json.data as { status: string }).status]).toEqual([200, "posted"]);
    const [adj] = await db.select().from(settlementAdjustments).where(eq(settlementAdjustments.status, "posted"));
    expect(adj!.amountMinor).toBe(-700);
    expect((await call(periodsRoute, { cookie: f1.cookie, body: { period: new Date().toISOString().slice(0, 7), action: "start_close", confirm: true } })).json.error?.code).toBe("VALIDATION");
    const d = new Date();
    const lastMonth = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
    const closing = await call(periodsRoute, { cookie: f1.cookie, body: { period: lastMonth, action: "start_close", confirm: true } });
    expect([closing.status, (closing.json.data as { status: string }).status]).toEqual([200, "closing"]);
    expect((await call(periodsRoute, { cookie: f1.cookie, body: { period: "2026-13", action: "start_close" } })).status).toBe(422);
  });

  it("adjustment approval interrupted after the claim: recovered once, journal entry exists once", async () => {
    const w = await shopWithDebt(db, "AdjCrash", 500_000);
    await yesterdaysPayment(w, 40_000);
    await importSettlements(db, utcDay(0), utcDay(1));
    const [batch] = await db.select().from(settlementBatches);
    const f1 = await adminSession(db, "finance_admin", { stepUp: true });
    const f2 = await adminSession(db, "finance_admin", { stepUp: true });
    const r = (await requestAdjustment(db, f1.actor, { batchReference: batch!.reference, merchantId: w.shop.ctx.shop.merchantId, amountMinor: 300, reason: "provider credited a missed refund fee", idempotencyKey: "adj-crash-0001" })) as { approvalId: string };
    // The approver's process claimed the approval and died before posting.
    await db.update(adminApprovals).set({ status: "executing", decidedBy: f2.actor.userId, decidedAt: new Date(Date.now() - 600_000) }).where(eq(adminApprovals.id, r.approvalId));
    expect(await recoverExecutingAdjustments(db)).toEqual({ checked: 1, recovered: 1 });
    expect(await recoverExecutingAdjustments(db)).toEqual({ checked: 0, recovered: 0 });
    const [a] = await db.select().from(adminApprovals).where(eq(adminApprovals.id, r.approvalId));
    expect(a!.status).toBe("executed");
    const entries = (await db.execute(sql`select count(*)::int as n from journal_entries where source_type = 'settlement_adjustment'`)) as unknown as { rows: { n: number }[] };
    expect(entries.rows[0]!.n).toBe(1);
    expect((await trialBalance(db)).balanced).toBe(true);
  });
});
