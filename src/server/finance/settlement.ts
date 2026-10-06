import "server-only";
import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import type { Db, Executor } from "../db/client";
import { adminApprovals, journalEntries, paymentRefunds, payments, settlementAdjustments, settlementBatches, settlementItems, shops } from "../db/schema";
import { getPaymentProvider, type ProviderSettlementReport } from "@/integrations/payments/provider";
import { AppError } from "../errors";
import { newReference } from "../secret";
import { inc } from "../metrics";
import { currentContext } from "../observability/context";
import type { Actor } from "../auth/context";
import { requireAdminPermission } from "../admin/core";
import { getSetting } from "../admin/settings";
import { writeAudit } from "../domain/audit";
import { emit } from "../domain/events";
import { openException } from "./exceptions";
import { quoteFee } from "./fees";
import { postEntry } from "./journal";
import { assertMinor, sum } from "./money";
import { assertTransition, SETTLEMENT_TRANSITIONS, type SettlementStatus } from "./state";
import { idempotent } from "./idempotency";

/**
 * Settlement (Phase 17 §17–§19). KREDI does not hold funds: a settlement
 * batch is the PROVIDER's report of what it paid out to merchants, imported
 * and checked, never created from KREDI's own numbers.
 *
 *   Payment ─▶ provider ─▶ provider settlement report ─▶ settlement_batches
 *                                                      └▶ settlement_items (per payment/refund, with fee)
 *
 * On import: Σ items = batch gross/fees, gross − fees + adjustments = net
 * (also a DB CHECK), every item linked to its KREDI payment/refund, every
 * fee compared with the versioned schedule in force at the capture. Any
 * disagreement → exception; the batch is stored as reported (or, if the
 * report is internally inconsistent, not stored at all) — never "fixed".
 * Payouts to merchants are ARCHITECTURALLY_READY_NOT_ACTIVATED (no table, no flow).
 */
type Batch = typeof settlementBatches.$inferSelect;

export async function importSettlement(db: Db, provider: string, rep: ProviderSettlementReport) {
  const itemsGross = sum(rep.items.map((i) => i.grossMinor));
  const itemsFees = sum(rep.items.map((i) => i.feeMinor));
  const consistent = rep.currency === "MAD" && itemsGross === rep.grossMinor && itemsFees === rep.feesMinor && rep.grossMinor - rep.feesMinor + rep.adjustmentsMinor === rep.netMinor;
  if (!consistent) {
    await openException(db, {
      type: "settlement_total_mismatch",
      severity: "critical",
      provider,
      externalReference: rep.settlementRef,
      amountMinor: rep.netMinor,
      expectedMinor: rep.grossMinor - rep.feesMinor + rep.adjustmentsMinor,
      detail: { currency: rep.currency, gross: rep.grossMinor, fees: rep.feesMinor, adjustments: rep.adjustmentsMinor, net: rep.netMinor, itemsGross, itemsFees, items: rep.items.length },
    });
    return { reference: null, imported: false, reason: "inconsistent_report" as const };
  }
  return idempotent(db, { scope: "system:settlement", operation: "import_settlement", key: `${provider}:${rep.settlementRef}` }, rep, async () => {
    const tolerance = await getSetting(db, "finance_fee_tolerance_minor");
    const out = await db.transaction(async (tx) => {
      const [batch] = await tx
        .insert(settlementBatches)
        .values({ reference: newReference("STB"), provider, providerSettlementRef: rep.settlementRef, settlementDate: rep.settlementDate, grossMinor: rep.grossMinor, feesMinor: rep.feesMinor, adjustmentsMinor: rep.adjustmentsMinor, netMinor: rep.netMinor, itemCount: rep.items.length, correlationId: currentContext()?.requestId ?? null })
        .returning();
      const problems: Parameters<typeof openException>[1][] = [];
      const refs = [...new Set(rep.items.map((i) => i.providerReference).filter((r): r is string => Boolean(r)))];
      const pays = refs.length ? await tx.select({ p: payments, merchantId: shops.merchantId }).from(payments).innerJoin(shops, eq(shops.id, payments.shopId)).where(and(eq(payments.provider, provider), inArray(payments.providerReference, refs))) : [];
      const byRef = new Map(pays.map((x) => [x.p.providerReference!, x]));
      const refundIds = rep.items.filter((i) => i.kind === "refund").map((i) => i.providerTxnId);
      const refunds = refundIds.length ? await tx.select().from(paymentRefunds).where(inArray(paymentRefunds.providerReference, refundIds)) : [];
      const refundByRef = new Map(refunds.map((r) => [r.providerReference!, r]));
      for (const i of rep.items) {
        const x = i.providerReference ? byRef.get(i.providerReference) : undefined;
        const p = x?.p;
        const quote = i.kind === "payment" && p ? await quoteFee(tx, "payment_processing", provider, i.grossMinor, p.createdAt) : null;
        await tx.insert(settlementItems).values({
          batchId: batch!.id,
          providerTxnId: i.providerTxnId,
          kind: i.kind,
          providerReference: i.providerReference,
          paymentId: p?.id ?? null,
          refundId: i.kind === "refund" ? (refundByRef.get(i.providerTxnId)?.id ?? null) : null,
          merchantId: x?.merchantId ?? null,
          shopId: p?.shopId ?? null,
          grossMinor: i.grossMinor,
          feeMinor: i.feeMinor,
          netMinor: i.grossMinor - i.feeMinor,
          expectedFeeMinor: quote?.feeMinor ?? null,
          feeScheduleId: quote?.scheduleId ?? null,
          feeScheduleVersion: quote?.version ?? null,
        });
        if (!p) problems.push({ type: "missing_in_kredi", severity: "high", provider, settlementBatchId: batch!.id, externalReference: i.providerTxnId, amountMinor: i.grossMinor, expectedMinor: 0, detail: { settlement: rep.settlementRef, providerReference: i.providerReference } });
        else if (i.kind === "payment" && Math.abs(i.grossMinor) !== p.amountMinor) problems.push({ type: "amount_mismatch", severity: "critical", provider, settlementBatchId: batch!.id, paymentId: p.id, shopId: p.shopId, internalReference: p.id, externalReference: i.providerTxnId, amountMinor: i.grossMinor, expectedMinor: p.amountMinor });
        else if (i.kind === "payment" && p.status !== "succeeded" && p.status !== "refunded") problems.push({ type: "status_mismatch", severity: "critical", provider, settlementBatchId: batch!.id, paymentId: p.id, shopId: p.shopId, internalReference: p.id, externalReference: i.providerTxnId, amountMinor: i.grossMinor, expectedMinor: 0, detail: { kredi: p.status, provider: "settled" } });
        else if (i.kind === "refund" && !refundByRef.get(i.providerTxnId)) problems.push({ type: "unexpected_refund", severity: "critical", provider, settlementBatchId: batch!.id, paymentId: p.id, shopId: p.shopId, externalReference: i.providerTxnId, amountMinor: -i.grossMinor, expectedMinor: 0 });
        if (i.kind === "payment" && p) {
          if (!quote) problems.push({ type: "fee_mismatch", severity: "medium", provider, settlementBatchId: batch!.id, paymentId: p.id, shopId: p.shopId, internalReference: p.id, externalReference: i.providerTxnId, amountMinor: i.feeMinor, expectedMinor: null, detail: { reason: "no_fee_schedule" } });
          else if (Math.abs(quote.feeMinor - i.feeMinor) > tolerance) problems.push({ type: "fee_mismatch", severity: "medium", provider, settlementBatchId: batch!.id, paymentId: p.id, shopId: p.shopId, internalReference: p.id, externalReference: i.providerTxnId, amountMinor: i.feeMinor, expectedMinor: quote.feeMinor, detail: { scheduleId: quote.scheduleId, version: quote.version } });
        }
      }
      if (rep.adjustmentsMinor !== 0) {
        await tx.insert(settlementAdjustments).values({ batchId: batch!.id, source: "provider", amountMinor: rep.adjustmentsMinor, reason: "reported by provider", status: "posted" });
      }
      const target: SettlementStatus = rep.status === "paid" ? "settled" : rep.status === "failed" ? "failed" : "pending";
      await walk(tx, batch!, target);
      for (const e of problems) await openException(tx, e);
      // One SettlementRecorded per shop present in the batch (outbox: same transaction as the batch).
      const perShop = new Map<string, number>();
      for (const i of rep.items) {
        const shopId = i.providerReference ? byRef.get(i.providerReference)?.p.shopId : undefined;
        if (shopId) perShop.set(shopId, (perShop.get(shopId) ?? 0) + i.grossMinor - i.feeMinor);
      }
      for (const [shopId, netMinor] of perShop) await emit(tx, { shopId, type: "SettlementRecorded", aggregateType: "settlement_batch", aggregateId: batch!.id, payload: { reference: batch!.reference, netMinor, currency: "MAD", settlementDate: rep.settlementDate, status: target } });
      await tx.update(settlementBatches).set({ reconciliationStatus: problems.length ? "exception" : "matched", updatedAt: new Date() }).where(eq(settlementBatches.id, batch!.id));
      await writeAudit(tx, { shopId: null, actorUserId: null, action: "finance.settlement_imported", entityType: "settlement_batch", entityId: batch!.id, requestId: currentContext()?.requestId ?? null, metadata: { reference: batch!.reference, provider, settlementRef: rep.settlementRef, gross: rep.grossMinor, fees: rep.feesMinor, net: rep.netMinor, items: rep.items.length, exceptions: problems.length, status: target } });
      return { batchId: batch!.id, reference: batch!.reference, exceptions: problems.length, status: target };
    });
    inc("finance_settlement_imported");
    await postSettlementJournal(db, out.batchId);
    return { ...out, imported: true as const };
  });
}

/** Walks the state machine to the reported state (created → pending → processing → settled), recording each step. */
async function walk(tx: Executor, b: Batch, target: SettlementStatus) {
  const path: Record<SettlementStatus, SettlementStatus[]> = { created: [], pending: ["pending"], processing: ["pending", "processing"], settled: ["pending", "processing", "settled"], failed: ["failed"], reversed: ["pending", "processing", "settled", "reversed"] };
  let from: SettlementStatus = b.status as SettlementStatus;
  for (const to of path[target]) {
    assertTransition(SETTLEMENT_TRANSITIONS, from, to, "settlement_batch");
    await tx.update(settlementBatches).set({ status: to, updatedAt: new Date(), ...(to === "settled" ? { settledAt: new Date() } : {}) }).where(and(eq(settlementBatches.id, b.id), eq(settlementBatches.status, from)));
    from = to;
  }
}

/** Clearing journal for a batch: fee per item, and per merchant the net paid out (when settled). Idempotent. */
export async function postSettlementJournal(db: Db, batchId: string) {
  const [b] = await db.select().from(settlementBatches).where(eq(settlementBatches.id, batchId)).limit(1);
  if (!b) return { posted: 0 };
  const items = await db.select().from(settlementItems).where(and(eq(settlementItems.batchId, b.id), sql`${settlementItems.merchantId} is not null`));
  let posted = 0;
  await db.transaction(async (tx) => {
    for (const i of items) {
      if (i.feeMinor > 0) {
        const r = await postEntry(tx, {
          dedupeKey: `settlement_item:${i.id}:fee`,
          sourceType: "settlement_item",
          sourceId: i.id,
          description: `Provider fee ${b.provider} ${i.providerTxnId}`,
          lines: [
            { account: { kind: "provider_fees", merchantId: i.merchantId!, provider: b.provider }, side: "debit", amountMinor: i.feeMinor },
            { account: { kind: "provider_receivable", merchantId: i.merchantId!, provider: b.provider }, side: "credit", amountMinor: i.feeMinor },
          ],
        });
        if (r.created) posted++;
      }
    }
    if (b.status === "settled") {
      const byMerchant = new Map<string, number>();
      for (const i of items) byMerchant.set(i.merchantId!, (byMerchant.get(i.merchantId!) ?? 0) + i.netMinor);
      for (const [merchantId, net] of byMerchant) {
        if (net === 0) continue;
        const r = await postEntry(tx, {
          dedupeKey: `settlement_batch:${b.id}:settled:${merchantId}`,
          sourceType: "settlement_batch",
          sourceId: b.id,
          description: `Payout ${b.reference} (${b.providerSettlementRef})`,
          lines:
            net > 0
              ? [
                  { account: { kind: "merchant_settled_funds", merchantId, provider: b.provider }, side: "debit", amountMinor: net },
                  { account: { kind: "provider_receivable", merchantId, provider: b.provider }, side: "credit", amountMinor: net },
                ]
              : [
                  { account: { kind: "provider_receivable", merchantId, provider: b.provider }, side: "debit", amountMinor: -net },
                  { account: { kind: "merchant_settled_funds", merchantId, provider: b.provider }, side: "credit", amountMinor: -net },
                ],
        });
        if (r.created) {
          posted++;
          const [shop] = await tx.select({ id: shops.id }).from(shops).where(eq(shops.merchantId, merchantId)).limit(1);
          if (shop) await emit(tx, { shopId: shop.id, type: "SettlementCompleted", aggregateType: "settlement_batch", aggregateId: b.id, payload: { reference: b.reference, netMinor: net, currency: "MAD", settlementDate: b.settlementDate } });
        }
      }
    }
  });
  return { posted };
}

/**
 * Journal for verified payments and completed refunds (finance job). Derived
 * from provider-verified records only; one entry per source (dedupe key).
 */
export async function postPaymentJournal(db: Db, limit = 500) {
  const caps = await db
    .select({ p: payments, merchantId: shops.merchantId })
    .from(payments)
    .innerJoin(shops, eq(shops.id, payments.shopId))
    .leftJoin(journalEntries, eq(journalEntries.dedupeKey, sql`'payment:' || ${payments.id}::text || ':captured'`))
    .where(and(inArray(payments.status, ["succeeded", "refunded"]), isNull(journalEntries.id)))
    .limit(limit);
  const refunds = await db
    .select({ r: paymentRefunds, provider: payments.provider, merchantId: shops.merchantId })
    .from(paymentRefunds)
    .innerJoin(payments, eq(payments.id, paymentRefunds.paymentId))
    .innerJoin(shops, eq(shops.id, payments.shopId))
    .leftJoin(journalEntries, eq(journalEntries.dedupeKey, sql`'refund:' || ${paymentRefunds.id}::text || ':completed'`))
    .where(and(eq(paymentRefunds.status, "completed"), isNull(journalEntries.id)))
    .limit(limit);
  let posted = 0;
  await db.transaction(async (tx) => {
    for (const { p, merchantId } of caps) {
      const r = await postEntry(tx, {
        dedupeKey: `payment:${p.id}:captured`,
        sourceType: "payment",
        sourceId: p.id,
        description: `Verified payment ${p.provider} ${p.providerReference}`,
        lines: [
          { account: { kind: "provider_receivable", merchantId, provider: p.provider }, side: "debit", amountMinor: p.amountMinor },
          { account: { kind: "merchant_collections", merchantId }, side: "credit", amountMinor: p.amountMinor },
        ],
      });
      if (r.created) posted++;
    }
    for (const { r, provider, merchantId } of refunds) {
      const e = await postEntry(tx, {
        dedupeKey: `refund:${r.id}:completed`,
        sourceType: "refund",
        sourceId: r.id,
        description: `Completed refund ${provider} ${r.providerReference}`,
        lines: [
          { account: { kind: "merchant_collections", merchantId }, side: "debit", amountMinor: r.amountMinor },
          { account: { kind: "provider_receivable", merchantId, provider }, side: "credit", amountMinor: r.amountMinor },
        ],
      });
      if (e.created) posted++;
    }
  });
  return { payments: caps.length, refunds: refunds.length, posted };
}

/** Imports the provider's settlement reports dated in [from, to). */
export async function importSettlements(db: Db, from: Date, to: Date) {
  const adapter = getPaymentProvider();
  if (!adapter?.listSettlements) return { skipped: "provider_settlements_not_configured" as const };
  const reports = await adapter.listSettlements(from, to);
  const results = [];
  for (const rep of reports) results.push(await importSettlement(db, adapter.name, rep));
  return { reports: reports.length, results };
}

/** Verified payments with no settlement item after N days → delayed_settlement (medium). */
export async function detectDelayedSettlements(db: Db, now = new Date()) {
  const adapter = getPaymentProvider();
  if (!adapter?.listSettlements) return { skipped: "provider_settlements_not_configured" as const };
  const days = await getSetting(db, "finance_settlement_expected_days");
  const rows = await db
    .select({ id: payments.id, shopId: payments.shopId, amountMinor: payments.amountMinor, ref: payments.providerReference, succeededAt: payments.succeededAt })
    .from(payments)
    .leftJoin(settlementItems, eq(settlementItems.paymentId, payments.id))
    .where(and(eq(payments.provider, adapter.name), inArray(payments.status, ["succeeded", "refunded"]), lt(payments.succeededAt, new Date(now.getTime() - days * 86_400_000)), isNull(settlementItems.id)))
    .limit(500);
  let created = 0;
  for (const r of rows) {
    const x = await openException(db, { type: "delayed_settlement", severity: "medium", provider: adapter.name, internalReference: r.id, externalReference: r.ref, paymentId: r.id, shopId: r.shopId, amountMinor: null, expectedMinor: r.amountMinor, detail: { succeededAt: r.succeededAt, expectedWithinDays: days } });
    if (x.created) created++;
  }
  return { checked: rows.length, created };
}

// ---------------------------------------------------------------- manual adjustments (§26–§27)

/**
 * A manual adjustment explains a settlement difference with a journal entry
 * (Dr/Cr settlement_adjustments vs provider_receivable). Above the threshold
 * it waits for a second finance admin. It never edits a batch or an item.
 */
export async function requestAdjustment(db: Db, actor: Actor, input: { batchReference: string; merchantId: string; amountMinor: number; reason: string; evidence?: string; idempotencyKey: string }) {
  requireAdminPermission(actor, "finance.reconcile");
  assertMinor(input.amountMinor, "amountMinor", { allowNegative: true });
  if (!input.reason?.trim() || input.reason.trim().length < 10) throw new AppError("VALIDATION", { fields: { reason: "required_min_10" } });
  const max = await getSetting(db, "finance_adjustment_max_minor");
  if (Math.abs(input.amountMinor) > max) throw new AppError("AMOUNT_TOO_LARGE", { maxMinor: max });
  return idempotent(db, { scope: "admin", operation: "settlement_adjustment", key: input.idempotencyKey, actorId: actor.userId, organizationId: input.merchantId }, { ...input, idempotencyKey: undefined }, async () => {
    const [b] = await db.select().from(settlementBatches).where(eq(settlementBatches.reference, input.batchReference)).limit(1);
    if (!b) throw new AppError("NOT_FOUND");
    const [adj] = await db.insert(settlementAdjustments).values({ batchId: b.id, source: "manual", amountMinor: input.amountMinor, reason: input.reason.trim(), evidence: input.evidence?.trim() || null, status: "pending_approval", requestedBy: actor.userId }).returning();
    const threshold = await getSetting(db, "finance_adjustment_approval_threshold_minor");
    await writeAudit(db, { shopId: null, actorUserId: actor.userId, action: "finance.adjustment_requested", entityType: "settlement_adjustment", entityId: adj!.id, requestId: actor.requestId, metadata: { batch: b.reference, merchantId: input.merchantId, amountMinor: input.amountMinor, reason: input.reason.trim() } });
    if (Math.abs(input.amountMinor) > threshold) {
      const approvalId = randomUUID();
      await db.insert(adminApprovals).values({ id: approvalId, kind: "settlement_adjustment", targetId: adj!.id, payload: { batch: b.reference, merchantId: input.merchantId, amountMinor: input.amountMinor }, reason: input.reason.trim(), requestedBy: actor.userId, expiresAt: new Date(Date.now() + 72 * 3_600_000) });
      await db.update(settlementAdjustments).set({ approvalId }).where(eq(settlementAdjustments.id, adj!.id));
      return { reference: adj!.id, status: "pending_approval" as const, approvalId };
    }
    return postAdjustment(db, actor, adj!.id, input.merchantId, b);
  });
}

async function postAdjustment(db: Db, actor: Pick<Actor, "userId" | "requestId">, adjustmentId: string, merchantId: string, b: Batch) {
  const [adj] = await db.select().from(settlementAdjustments).where(eq(settlementAdjustments.id, adjustmentId)).limit(1);
  const amt = adj!.amountMinor;
  return db.transaction(async (tx) => {
    const e = await postEntry(tx, {
      dedupeKey: `settlement_adjustment:${adjustmentId}`,
      sourceType: "settlement_adjustment",
      sourceId: adjustmentId,
      description: `Adjustment on ${b.reference}: ${adj!.reason}`,
      createdBy: actor.userId,
      lines:
        amt > 0
          ? [
              { account: { kind: "provider_receivable", merchantId, provider: b.provider }, side: "debit", amountMinor: amt },
              { account: { kind: "settlement_adjustments", merchantId, provider: b.provider }, side: "credit", amountMinor: amt },
            ]
          : [
              { account: { kind: "settlement_adjustments", merchantId, provider: b.provider }, side: "debit", amountMinor: -amt },
              { account: { kind: "provider_receivable", merchantId, provider: b.provider }, side: "credit", amountMinor: -amt },
            ],
    });
    const [done] = await tx.update(settlementAdjustments).set({ status: "posted", journalEntryId: e.id }).where(and(eq(settlementAdjustments.id, adjustmentId), eq(settlementAdjustments.status, "pending_approval"))).returning({ id: settlementAdjustments.id });
    if (!done) throw new AppError("CONFLICT", { reason: "decided_meanwhile" });
    await writeAudit(tx, { shopId: null, actorUserId: actor.userId, action: "finance.adjustment_posted", entityType: "settlement_adjustment", entityId: adjustmentId, requestId: actor.requestId, metadata: { batch: b.reference, merchantId, amountMinor: amt, journal: e.reference } });
    return { reference: adjustmentId, status: "posted" as const, journalReference: e.reference };
  });
}

/** Second pair of eyes (finance.approve, never the requester). */
export async function decideAdjustment(db: Db, actor: Actor, approvalId: string, decision: "approve" | "reject", note: string) {
  requireAdminPermission(actor, "finance.approve");
  if (!note?.trim()) throw new AppError("VALIDATION", { fields: { note: "required" } });
  const [a] = await db.select().from(adminApprovals).where(and(eq(adminApprovals.id, approvalId), eq(adminApprovals.kind, "settlement_adjustment"))).limit(1);
  if (!a) throw new AppError("NOT_FOUND");
  if (a.requestedBy === actor.userId) throw new AppError("FORBIDDEN", { reason: "self_approval" });
  if (a.status === "pending" && a.expiresAt < new Date()) throw new AppError("CONFLICT", { reason: "expired" });
  const [claimed] = await db
    .update(adminApprovals)
    .set({ status: decision === "approve" ? "executing" : "rejected", decidedBy: actor.userId, decidedAt: new Date(), decisionNote: note.slice(0, 500) })
    .where(and(eq(adminApprovals.id, a.id), eq(adminApprovals.status, "pending")))
    .returning({ id: adminApprovals.id });
  if (!claimed) throw new AppError("CONFLICT", { reason: "decided_meanwhile" });
  if (decision === "reject") {
    await db.update(settlementAdjustments).set({ status: "rejected" }).where(and(eq(settlementAdjustments.id, a.targetId), eq(settlementAdjustments.status, "pending_approval")));
    await writeAudit(db, { shopId: null, actorUserId: actor.userId, action: "finance.adjustment_rejected", entityType: "settlement_adjustment", entityId: a.targetId, requestId: actor.requestId, metadata: { approvalId, note } });
    return { reference: a.targetId, status: "rejected" as const };
  }
  const p = a.payload as { batch: string; merchantId: string };
  const [b] = await db.select().from(settlementBatches).where(eq(settlementBatches.reference, p.batch)).limit(1);
  try {
    const out = await postAdjustment(db, actor, a.targetId, p.merchantId, b!);
    await db.update(adminApprovals).set({ status: "executed", result: out }).where(and(eq(adminApprovals.id, a.id), eq(adminApprovals.status, "executing")));
    return out;
  } catch (e) {
    // Refused (e.g. the period is closing): the approval fails visibly; the adjustment stays pending_approval for a new request.
    await db.update(adminApprovals).set({ status: "failed", result: { error: e instanceof AppError ? e.code : "INTERNAL" } }).where(and(eq(adminApprovals.id, a.id), eq(adminApprovals.status, "executing")));
    throw e;
  }
}

/**
 * Recovery (finance job): an approved adjustment whose process died between the
 * claim and the journal entry is posted again (the entry is keyed by the
 * adjustment id, so it exists at most once), or marked executed if it was posted.
 */
export async function recoverExecutingAdjustments(db: Db, opts: { olderThanMs?: number } = {}) {
  const stuck = await db
    .select()
    .from(adminApprovals)
    .where(and(eq(adminApprovals.kind, "settlement_adjustment"), eq(adminApprovals.status, "executing"), lt(adminApprovals.decidedAt, new Date(Date.now() - (opts.olderThanMs ?? 300_000)))))
    .limit(20);
  let recovered = 0;
  for (const a of stuck) {
    try {
      const [adj] = await db.select().from(settlementAdjustments).where(eq(settlementAdjustments.id, a.targetId)).limit(1);
      let out: Record<string, unknown>;
      if (adj?.status === "posted") {
        out = { reference: adj.id, status: "posted", recovered: true };
      } else {
        const p = a.payload as { batch: string; merchantId: string };
        const [b] = await db.select().from(settlementBatches).where(eq(settlementBatches.reference, p.batch)).limit(1);
        if (!b) throw new AppError("NOT_FOUND");
        out = { ...(await postAdjustment(db, { userId: a.decidedBy!, requestId: `recovery:${a.id}` }, a.targetId, p.merchantId, b)), recovered: true };
      }
      await db.update(adminApprovals).set({ status: "executed", result: out }).where(and(eq(adminApprovals.id, a.id), eq(adminApprovals.status, "executing")));
      recovered++;
    } catch (e) {
      await db.update(adminApprovals).set({ status: "failed", result: { error: e instanceof AppError ? e.code : "INTERNAL", recovered: true } }).where(and(eq(adminApprovals.id, a.id), eq(adminApprovals.status, "executing")));
    }
  }
  return { checked: stuck.length, recovered };
}

export async function listBatches(db: Executor, limit = 50) {
  return db.select().from(settlementBatches).orderBy(desc(settlementBatches.createdAt)).limit(Math.min(limit, 200));
}

export async function batchDetail(db: Executor, reference: string) {
  const [b] = await db.select().from(settlementBatches).where(eq(settlementBatches.reference, reference)).limit(1);
  if (!b) throw new AppError("NOT_FOUND");
  const items = await db.select().from(settlementItems).where(eq(settlementItems.batchId, b.id)).limit(1000);
  const adjustments = await db.select().from(settlementAdjustments).where(eq(settlementAdjustments.batchId, b.id));
  return { batch: b, items, adjustments, totals: { itemsGross: sum(items.map((i) => i.grossMinor)), itemsFees: sum(items.map((i) => i.feeMinor)), itemsNet: sum(items.map((i) => i.netMinor)) } };
}
