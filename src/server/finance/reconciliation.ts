import "server-only";
import { and, desc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import type { Db, Executor } from "../db/client";
import { financialReconciliationRuns, paymentAttempts, paymentRefunds, payments, providerTransactions, reconciliationExceptions, reconciliationMatches } from "../db/schema";
import { getPaymentProvider, type ProviderStatementLine } from "@/integrations/payments/provider";
import { AppError } from "../errors";
import { newReference } from "../secret";
import { log } from "../log";
import { currentContext } from "../observability/context";
import type { Actor } from "../auth/context";
import { requireAdminPermission } from "../admin/core";
import { writeAudit } from "../domain/audit";
import { openException, type NewException } from "./exceptions";
import { assertTransition, RECONCILIATION_TRANSITIONS } from "./state";
import { sum } from "./money";

/**
 * Payment reconciliation (Phase 17 §14–§16): KREDI payment records ↔ the
 * provider's statement. Deterministic, in this order:
 *   1. provider reference (payments.provider_reference / attempts / refund reference)
 *   2. then amount, currency, status compared field by field
 * Every disagreement is an exception; nothing on either side is changed.
 * AI plays no part in matching (it may summarise exceptions for a person).
 *
 * Timing: a KREDI payment confirmed in the last GRACE_MS that is not yet on
 * the statement is "unmatched" (counted, run = partially_matched), not an
 * exception; the next run decides.
 */
const GRACE_MS = 60 * 60_000;
const LOOKBACK_MS = 3 * 86_400_000;

type Line = typeof providerTransactions.$inferSelect;

/** Imports statement lines (immutable). A known id with different content is a duplicate_provider_txn exception. */
export async function importStatement(db: Db, provider: string, lines: ProviderStatementLine[]) {
  let inserted = 0;
  let conflicts = 0;
  for (const l of lines) {
    const [row] = await db
      .insert(providerTransactions)
      .values({ provider, providerTxnId: l.providerTxnId, kind: l.kind, providerReference: l.providerReference, amountMinor: l.amountMinor, currency: l.currency, status: l.status, occurredAt: new Date(l.occurredAt), settlementReference: l.settlementReference, raw: l as never })
      .onConflictDoNothing({ target: [providerTransactions.provider, providerTransactions.providerTxnId] })
      .returning({ id: providerTransactions.id });
    if (row) {
      inserted++;
      continue;
    }
    const [prev] = await db.select().from(providerTransactions).where(and(eq(providerTransactions.provider, provider), eq(providerTransactions.providerTxnId, l.providerTxnId))).limit(1);
    if (prev && (prev.amountMinor !== l.amountMinor || prev.currency !== l.currency || prev.providerReference !== l.providerReference || prev.kind !== l.kind)) {
      conflicts++;
      await openException(db, { type: "duplicate_provider_txn", severity: "critical", provider, externalReference: l.providerTxnId, amountMinor: l.amountMinor, expectedMinor: prev.amountMinor, detail: { reason: "same_txn_id_different_content", stored: { amountMinor: prev.amountMinor, currency: prev.currency, reference: prev.providerReference }, received: l } });
    }
  }
  return { received: lines.length, inserted, conflicts };
}

export interface RunInput {
  provider?: string;
  windowStart: Date;
  windowEnd: Date;
  now?: Date;
}

export async function runPaymentReconciliation(db: Db, actor: Actor | null, input: RunInput) {
  if (actor) requireAdminPermission(actor, "finance.reconcile");
  const adapter = getPaymentProvider();
  const provider = input.provider ?? adapter?.name;
  if (!adapter || !provider || adapter.name !== provider || !adapter.listTransactions) throw new AppError("PAYMENT_UNAVAILABLE", { reason: "provider_statement_not_configured" });
  if (input.windowEnd <= input.windowStart) throw new AppError("VALIDATION", { fields: { window: "empty" } });
  const now = input.now ?? new Date();

  // 1. Statement: the window plus a look-back/ahead, so a capture recorded on the day before still matches.
  const imported = await importStatement(db, provider, await adapter.listTransactions(new Date(input.windowStart.getTime() - LOOKBACK_MS), new Date(input.windowEnd.getTime() + LOOKBACK_MS)));

  const [run] = await db
    .insert(financialReconciliationRuns)
    .values({ reference: newReference("RCN"), provider, scope: "payments", windowStart: input.windowStart, windowEnd: input.windowEnd, startedBy: actor?.userId ?? null, correlationId: currentContext()?.requestId ?? null })
    .returning();
  const runId = run!.id;
  const matches: (typeof reconciliationMatches.$inferInsert)[] = [];
  const exceptions: NewException[] = [];
  const ex = (e: Omit<NewException, "provider" | "runId">) => exceptions.push({ ...e, provider, runId });

  // 2. KREDI side in the window: verified payments (by confirmation time) and completed refunds.
  const kp = await db
    .select()
    .from(payments)
    .where(and(eq(payments.provider, provider), inArray(payments.status, ["succeeded", "refunded"]), gte(payments.succeededAt, input.windowStart), lt(payments.succeededAt, input.windowEnd)));
  const kr = await db
    .select({ r: paymentRefunds, shopId: payments.shopId, paymentRef: payments.providerReference })
    .from(paymentRefunds)
    .innerJoin(payments, eq(payments.id, paymentRefunds.paymentId))
    .where(and(eq(payments.provider, provider), eq(paymentRefunds.status, "completed"), gte(paymentRefunds.completedAt, input.windowStart), lt(paymentRefunds.completedAt, input.windowEnd)));

  // 3. Provider side in the window.
  const lines = await db
    .select()
    .from(providerTransactions)
    .where(and(eq(providerTransactions.provider, provider), gte(providerTransactions.occurredAt, input.windowStart), lt(providerTransactions.occurredAt, input.windowEnd)));
  const allPaymentLines = async (refs: string[]): Promise<Line[]> =>
    refs.length ? db.select().from(providerTransactions).where(and(eq(providerTransactions.provider, provider), eq(providerTransactions.kind, "payment"), inArray(providerTransactions.providerReference, refs))) : [];

  // KREDI payments → provider capture lines (any date: the capture may predate confirmation).
  const capturesByRef = new Map<string, Line[]>();
  for (const l of await allPaymentLines(kp.map((p) => p.providerReference!).filter(Boolean))) (capturesByRef.get(l.providerReference!) ?? capturesByRef.set(l.providerReference!, []).get(l.providerReference!)!).push(l);
  for (const p of kp) {
    const caps = p.providerReference ? (capturesByRef.get(p.providerReference) ?? []) : [];
    if (caps.length === 0) {
      if (p.succeededAt && now.getTime() - p.succeededAt.getTime() < GRACE_MS) matches.push({ runId, paymentId: p.id, result: "unmatched", rule: "awaiting_statement" });
      else {
        matches.push({ runId, paymentId: p.id, result: "mismatch", rule: "missing_at_provider" });
        ex({ type: "missing_at_provider", severity: "critical", internalReference: p.id, externalReference: p.providerReference, paymentId: p.id, shopId: p.shopId, amountMinor: null, expectedMinor: p.amountMinor, detail: { kredi: { status: p.status, amountMinor: p.amountMinor } } });
      }
      continue;
    }
    const cap = caps[0]!;
    if (caps.length > 1) ex({ type: "duplicate_provider_txn", severity: "critical", internalReference: p.id, externalReference: p.providerReference, paymentId: p.id, shopId: p.shopId, amountMinor: sum(caps.map((c) => c.amountMinor)), expectedMinor: p.amountMinor, detail: { providerTxnIds: caps.map((c) => c.providerTxnId) } });
    if (cap.currency !== p.currency) {
      matches.push({ runId, paymentId: p.id, providerTransactionId: cap.id, result: "mismatch", rule: "currency" });
      ex({ type: "currency_mismatch", severity: "critical", internalReference: p.id, externalReference: cap.providerTxnId, paymentId: p.id, shopId: p.shopId, amountMinor: cap.amountMinor, expectedMinor: p.amountMinor, detail: { kredi: p.currency, provider: cap.currency } });
    } else if (cap.amountMinor !== p.amountMinor) {
      matches.push({ runId, paymentId: p.id, providerTransactionId: cap.id, result: "mismatch", rule: "amount" });
      ex({ type: "amount_mismatch", severity: "critical", internalReference: p.id, externalReference: cap.providerTxnId, paymentId: p.id, shopId: p.shopId, amountMinor: cap.amountMinor, expectedMinor: p.amountMinor });
    } else if (p.ledgerStatus !== "posted" && p.ledgerStatus !== "needs_review") {
      matches.push({ runId, paymentId: p.id, providerTransactionId: cap.id, result: "mismatch", rule: "ledger_posting" });
      ex({ type: "ledger_missing", severity: "high", internalReference: p.id, externalReference: cap.providerTxnId, paymentId: p.id, shopId: p.shopId, amountMinor: cap.amountMinor, expectedMinor: p.amountMinor, detail: { ledgerStatus: p.ledgerStatus } });
    } else {
      matches.push({ runId, paymentId: p.id, providerTransactionId: cap.id, result: "matched", rule: "provider_reference+amount+currency" });
    }
  }

  // Provider lines in the window → KREDI.
  const knownRefs = new Set(kp.map((p) => p.providerReference));
  const refundRefs = new Set(kr.map((x) => x.r.providerReference));
  const linesNeedingLookup = lines.filter((l) => (l.kind === "payment" && !knownRefs.has(l.providerReference)) || (l.kind === "refund" && !refundRefs.has(l.providerTxnId)));
  const lookupRefs = [...new Set(linesNeedingLookup.map((l) => l.providerReference).filter((r): r is string => Boolean(r)))];
  const paymentsByRef = new Map<string, typeof payments.$inferSelect>();
  if (lookupRefs.length) for (const p of await db.select().from(payments).where(and(eq(payments.provider, provider), inArray(payments.providerReference, lookupRefs)))) paymentsByRef.set(p.providerReference!, p);
  const attemptsByRef = new Map<string, string>();
  if (lookupRefs.length) for (const a of await db.select({ ref: paymentAttempts.providerReference, paymentId: paymentAttempts.paymentId }).from(paymentAttempts).where(and(eq(paymentAttempts.provider, provider), inArray(paymentAttempts.providerReference, lookupRefs)))) attemptsByRef.set(a.ref!, a.paymentId);

  for (const l of lines) {
    if (l.kind === "payment") {
      if (knownRefs.has(l.providerReference)) continue; // matched above from the KREDI side
      const p = l.providerReference ? paymentsByRef.get(l.providerReference) : undefined;
      if (p && (p.status === "succeeded" || p.status === "refunded")) {
        // Confirmed outside this window: matched by reference, compared field by field.
        matches.push({ runId, paymentId: p.id, providerTransactionId: l.id, result: p.amountMinor === l.amountMinor && p.currency === l.currency ? "matched" : "mismatch", rule: "provider_reference(out_of_window)" });
        if (p.amountMinor !== l.amountMinor) ex({ type: "amount_mismatch", severity: "critical", internalReference: p.id, externalReference: l.providerTxnId, paymentId: p.id, shopId: p.shopId, amountMinor: l.amountMinor, expectedMinor: p.amountMinor });
        continue;
      }
      const paymentId = p?.id ?? (l.providerReference ? attemptsByRef.get(l.providerReference) : undefined);
      if (paymentId) {
        // The provider captured money for a payment KREDI does not consider paid (status, not money, disagrees).
        const kp2 = p ?? (await db.select().from(payments).where(eq(payments.id, paymentId)).limit(1))[0];
        matches.push({ runId, paymentId, providerTransactionId: l.id, result: "mismatch", rule: "status" });
        ex({ type: "status_mismatch", severity: "critical", internalReference: paymentId, externalReference: l.providerTxnId, paymentId, shopId: kp2?.shopId ?? null, amountMinor: l.amountMinor, expectedMinor: 0, detail: { kredi: { status: kp2?.status }, provider: { status: l.status } } });
      } else {
        matches.push({ runId, providerTransactionId: l.id, result: "mismatch", rule: "unknown_reference" });
        ex({ type: "missing_in_kredi", severity: "high", externalReference: l.providerTxnId, amountMinor: l.amountMinor, expectedMinor: 0, detail: { providerReference: l.providerReference } });
      }
    } else if (l.kind === "refund") {
      if (refundRefs.has(l.providerTxnId)) continue;
      ex({ type: "unexpected_refund", severity: "critical", externalReference: l.providerTxnId, paymentId: (l.providerReference && paymentsByRef.get(l.providerReference)?.id) || null, amountMinor: l.amountMinor, expectedMinor: 0, detail: { providerReference: l.providerReference } });
      matches.push({ runId, providerTransactionId: l.id, result: "mismatch", rule: "unexpected_refund" });
    } else if (l.kind === "chargeback" || l.kind === "adjustment") {
      ex({ type: "unexpected_reversal", severity: "critical", externalReference: l.providerTxnId, amountMinor: l.amountMinor, expectedMinor: 0, detail: { kind: l.kind, providerReference: l.providerReference } });
      matches.push({ runId, providerTransactionId: l.id, result: "mismatch", rule: l.kind });
    }
  }

  // KREDI refunds → provider refund lines.
  const refundLines = kr.length ? await db.select().from(providerTransactions).where(and(eq(providerTransactions.provider, provider), eq(providerTransactions.kind, "refund"), inArray(providerTransactions.providerTxnId, kr.map((x) => x.r.providerReference ?? "")))) : [];
  const refundLineById = new Map(refundLines.map((l) => [l.providerTxnId, l]));
  for (const { r, shopId } of kr) {
    const l = r.providerReference ? refundLineById.get(r.providerReference) : undefined;
    if (!l) {
      matches.push({ runId, refundId: r.id, paymentId: r.paymentId, result: "mismatch", rule: "refund_missing_at_provider" });
      ex({ type: "missing_at_provider", severity: "high", internalReference: r.id, externalReference: r.providerReference, paymentId: r.paymentId, shopId, amountMinor: null, expectedMinor: r.amountMinor, detail: { kind: "refund" } });
    } else if (l.amountMinor !== r.amountMinor) {
      matches.push({ runId, refundId: r.id, paymentId: r.paymentId, providerTransactionId: l.id, result: "mismatch", rule: "refund_amount" });
      ex({ type: "refund_mismatch", severity: "critical", internalReference: r.id, externalReference: l.providerTxnId, paymentId: r.paymentId, shopId, amountMinor: l.amountMinor, expectedMinor: r.amountMinor });
    } else matches.push({ runId, refundId: r.id, paymentId: r.paymentId, providerTransactionId: l.id, result: "matched", rule: "refund_reference+amount" });
  }

  if (matches.length) await db.insert(reconciliationMatches).values(matches);
  let created = 0;
  for (const e of exceptions) if ((await openException(db, e)).created) created++;

  const krediTotal = sum(kp.map((p) => p.amountMinor)) - sum(kr.map((x) => x.r.amountMinor));
  const providerTotal = sum(lines.filter((l) => l.kind === "payment").map((l) => l.amountMinor)) - sum(lines.filter((l) => l.kind === "refund").map((l) => l.amountMinor));
  const matched = matches.filter((m) => m.result === "matched").length;
  const unmatched = matches.filter((m) => m.result === "unmatched").length;
  const status = exceptions.length ? "exception" : unmatched ? "partially_matched" : "matched";
  assertTransition(RECONCILIATION_TRANSITIONS, "open", status, "reconciliation_run");
  await db
    .update(financialReconciliationRuns)
    .set({ status, krediCount: kp.length + kr.length, providerCount: lines.length, matchedCount: matched, unmatchedCount: unmatched + matches.filter((m) => m.result === "mismatch").length, exceptionCount: exceptions.length, krediTotalMinor: krediTotal, providerTotalMinor: providerTotal, differenceMinor: providerTotal - krediTotal, finishedAt: new Date() })
    .where(eq(financialReconciliationRuns.id, runId));
  await writeAudit(db, { shopId: null, actorUserId: actor?.userId ?? null, action: "finance.reconciliation_run", entityType: "reconciliation_run", entityId: runId, requestId: currentContext()?.requestId ?? null, metadata: { reference: run!.reference, provider, status, matched, exceptions: exceptions.length, newExceptions: created, imported } });
  if (exceptions.length) log.warn("finance.reconciliation_exceptions", { run: run!.reference, provider, exceptions: exceptions.length });
  return { runId, reference: run!.reference, status, kredi: kp.length + kr.length, provider: lines.length, matched, unmatched, exceptions: exceptions.length, newExceptions: created, krediTotalMinor: krediTotal, providerTotalMinor: providerTotal, differenceMinor: providerTotal - krediTotal, imported };
}

/** Close a run: only when nothing is left open (matched, or resolved). Audited; the run is then read-only. */
export async function closeRun(db: Db, actor: Actor, reference: string) {
  requireAdminPermission(actor, "finance.reconcile");
  const [r] = await db.select().from(financialReconciliationRuns).where(eq(financialReconciliationRuns.reference, reference)).limit(1);
  if (!r) throw new AppError("NOT_FOUND");
  assertTransition(RECONCILIATION_TRANSITIONS, r.status, "closed", "reconciliation_run");
  const [open] = await db.select({ n: sql<number>`count(*)::int` }).from(reconciliationExceptions).where(and(eq(reconciliationExceptions.runId, r.id), inArray(reconciliationExceptions.status, ["open", "investigating", "escalated"])));
  if ((open?.n ?? 0) > 0) throw new AppError("INVALID_STATE", { reason: "open_exceptions" });
  await db.update(financialReconciliationRuns).set({ status: "closed", closedAt: new Date(), closedBy: actor.userId }).where(and(eq(financialReconciliationRuns.id, r.id), eq(financialReconciliationRuns.status, r.status)));
  await writeAudit(db, { shopId: null, actorUserId: actor.userId, action: "finance.reconciliation_closed", entityType: "reconciliation_run", entityId: r.id, requestId: actor.requestId, metadata: { reference } });
  return { reference, status: "closed" as const };
}

export async function listRuns(db: Executor, limit = 50) {
  return db.select().from(financialReconciliationRuns).orderBy(desc(financialReconciliationRuns.startedAt)).limit(Math.min(limit, 200));
}

/** Daily job: yesterday (UTC), once per provider unless forced. */
export async function dailyPaymentReconciliation(db: Db, now = new Date()) {
  const adapter = getPaymentProvider();
  if (!adapter?.listTransactions) return { skipped: "provider_statement_not_configured" };
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const start = new Date(end.getTime() - 86_400_000);
  const [done] = await db
    .select({ id: financialReconciliationRuns.id })
    .from(financialReconciliationRuns)
    .where(and(eq(financialReconciliationRuns.provider, adapter.name), eq(financialReconciliationRuns.scope, "payments"), eq(financialReconciliationRuns.windowStart, start), eq(financialReconciliationRuns.windowEnd, end)))
    .limit(1);
  if (done) return { skipped: "already_run" };
  return runPaymentReconciliation(db, null, { windowStart: start, windowEnd: end, now });
}
