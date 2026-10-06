import "server-only";
import { and, asc, eq, inArray, or, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import {
  auditLogs,
  domainEvents,
  journalEntries,
  journalLines,
  accountingAccounts,
  ledgerTransactions,
  paymentAttempts,
  paymentEvents,
  paymentRefunds,
  paymentWebhooks,
  payments,
  reconciliationExceptions,
  reconciliationMatches,
  financialReconciliationRuns,
  settlementBatches,
  settlementItems,
  providerTransactions,
} from "../db/schema";
import { AppError } from "../errors";
import type { Actor } from "../auth/context";
import { requireAdminPermission } from "../admin/core";
import { writeAudit } from "../domain/audit";

/**
 * End-to-end money trace (Phase 17 §53). From any handle — payment id,
 * ledger reference (K-/P-…), provider reference, refund id — returns every
 * linked record across the four domains, in order, with the request and
 * trace ids that connect them:
 *   user action → API request (audit request id) → payment + attempts + webhooks
 *   → ledger transaction → domain events (correlation id) → refund → provider
 *   statement → settlement item/batch → reconciliation match/exception → journal
 * Read-only, finance.view, audited (who looked at which money trail).
 */
export async function moneyTrace(db: Db, actor: Actor, handle: string) {
  requireAdminPermission(actor, "finance.view");
  const h = handle.trim();
  if (!h || h.length > 120) throw new AppError("VALIDATION", { fields: { handle: "invalid" } });
  const isUuid = /^[0-9a-f-]{36}$/i.test(h);

  let p: typeof payments.$inferSelect | undefined;
  if (isUuid) [p] = await db.select().from(payments).where(eq(payments.id, h)).limit(1);
  if (!p && isUuid) {
    const [r] = await db.select({ paymentId: paymentRefunds.paymentId }).from(paymentRefunds).where(eq(paymentRefunds.id, h)).limit(1);
    if (r) [p] = await db.select().from(payments).where(eq(payments.id, r.paymentId)).limit(1);
  }
  if (!p) {
    const [a] = await db.select({ paymentId: paymentAttempts.paymentId }).from(paymentAttempts).where(eq(paymentAttempts.providerReference, h)).limit(1);
    if (a) [p] = await db.select().from(payments).where(eq(payments.id, a.paymentId)).limit(1);
  }
  let tx: typeof ledgerTransactions.$inferSelect | undefined;
  if (!p) {
    [tx] = await db.select().from(ledgerTransactions).where(eq(ledgerTransactions.reference, h.toUpperCase())).limit(1);
    if (tx?.source === "payment_provider") [p] = await db.select().from(payments).where(eq(sql`${payments.id}::text`, tx.clientOperationId)).limit(1);
  }
  if (!p && !tx) throw new AppError("NOT_FOUND");
  if (p?.ledgerTransactionId && !tx) [tx] = await db.select().from(ledgerTransactions).where(eq(ledgerTransactions.id, p.ledgerTransactionId)).limit(1);

  const paymentId = p?.id ?? null;
  const attempts = paymentId ? await db.select().from(paymentAttempts).where(eq(paymentAttempts.paymentId, paymentId)).orderBy(asc(paymentAttempts.attemptNo)) : [];
  const events = paymentId ? await db.select().from(paymentEvents).where(eq(paymentEvents.paymentId, paymentId)).orderBy(asc(paymentEvents.createdAt)) : [];
  const webhooks = paymentId ? await db.select({ id: paymentWebhooks.id, providerEventId: paymentWebhooks.providerEventId, outcome: paymentWebhooks.outcome, rejectReason: paymentWebhooks.rejectReason, receivedAt: paymentWebhooks.receivedAt }).from(paymentWebhooks).where(eq(paymentWebhooks.paymentId, paymentId)) : [];
  const refunds = paymentId ? await db.select().from(paymentRefunds).where(eq(paymentRefunds.paymentId, paymentId)).orderBy(asc(paymentRefunds.createdAt)) : [];
  const reversals = tx ? await db.select().from(ledgerTransactions).where(eq(ledgerTransactions.reversesTransactionId, tx.id)) : [];
  const aggregateIds = [paymentId, tx?.id, tx?.accountId].filter((x): x is string => Boolean(x));
  const domain = aggregateIds.length ? await db.select({ id: domainEvents.id, type: domainEvents.type, version: domainEvents.version, correlationId: domainEvents.correlationId, traceId: domainEvents.traceId, createdAt: domainEvents.createdAt, publishedAt: domainEvents.publishedAt }).from(domainEvents).where(inArray(domainEvents.aggregateId, aggregateIds)).orderBy(asc(domainEvents.createdAt)).limit(100) : [];
  const providerRefs = attempts.map((a) => a.providerReference).filter((x): x is string => Boolean(x));
  const statement = providerRefs.length ? await db.select().from(providerTransactions).where(or(inArray(providerTransactions.providerReference, providerRefs), inArray(providerTransactions.providerTxnId, refunds.map((r) => r.providerReference ?? "-")))) : [];
  const items = paymentId ? await db.select({ item: settlementItems, batch: { reference: settlementBatches.reference, status: settlementBatches.status, settlementDate: settlementBatches.settlementDate, providerSettlementRef: settlementBatches.providerSettlementRef } }).from(settlementItems).innerJoin(settlementBatches, eq(settlementBatches.id, settlementItems.batchId)).where(eq(settlementItems.paymentId, paymentId)) : [];
  const matches = paymentId ? await db.select({ result: reconciliationMatches.result, rule: reconciliationMatches.rule, run: financialReconciliationRuns.reference, createdAt: reconciliationMatches.createdAt }).from(reconciliationMatches).innerJoin(financialReconciliationRuns, eq(financialReconciliationRuns.id, reconciliationMatches.runId)).where(eq(reconciliationMatches.paymentId, paymentId)) : [];
  const exceptions = paymentId ? await db.select().from(reconciliationExceptions).where(eq(reconciliationExceptions.paymentId, paymentId)) : [];
  // Payout entries are per merchant per batch: the batch id links them (they may include other payments of that batch).
  const sourceIds = [paymentId, ...refunds.map((r) => r.id), ...items.map((i) => i.item.id), ...items.map((i) => i.item.batchId)].filter((x): x is string => Boolean(x));
  const journal = sourceIds.length
    ? await db
        .select({ reference: journalEntries.reference, sourceType: journalEntries.sourceType, description: journalEntries.description, postedAt: journalEntries.postedAt, account: accountingAccounts.code, side: journalLines.side, amountMinor: journalLines.amountMinor })
        .from(journalEntries)
        .innerJoin(journalLines, eq(journalLines.entryId, journalEntries.id))
        .innerJoin(accountingAccounts, eq(accountingAccounts.id, journalLines.accountId))
        .where(inArray(journalEntries.sourceId, sourceIds))
        .orderBy(asc(journalEntries.postedAt))
    : [];
  const entityIds = [paymentId, tx?.id, ...refunds.map((r) => r.id)].filter((x): x is string => Boolean(x));
  const audit = entityIds.length ? await db.select({ action: auditLogs.action, requestId: auditLogs.requestId, actorUserId: auditLogs.actorUserId, createdAt: auditLogs.createdAt }).from(auditLogs).where(and(inArray(auditLogs.entityId, entityIds))).orderBy(asc(auditLogs.createdAt)).limit(200) : [];

  await writeAudit(db, { shopId: p?.shopId ?? tx?.shopId ?? null, actorUserId: actor.userId, action: "admin.lookup", entityType: "money_trace", entityId: paymentId ?? tx?.id ?? null, requestId: actor.requestId, metadata: { handle: h } });
  return {
    handle: h,
    domains: {
      creditLedger: tx ? { id: tx.id, reference: tx.reference, type: tx.type, amountMinor: tx.amountMinor, accountId: tx.accountId, shopId: tx.shopId, source: tx.source, operationId: tx.clientOperationId, postedAt: tx.postedAt, reversals: reversals.map((r) => ({ reference: r.reference, reason: r.reason, operationId: r.clientOperationId })) } : null,
      providerProcessing: p ? { payment: { id: p.id, status: p.status, ledgerStatus: p.ledgerStatus, amountMinor: p.amountMinor, currency: p.currency, provider: p.provider, providerReference: p.providerReference, reviewReason: p.reviewReason }, attempts: attempts.map((a) => ({ no: a.attemptNo, status: a.status, providerReference: a.providerReference, idempotencyKey: a.idempotencyKey })), events, webhooks, refunds, statement } : null,
      settlement: items,
      reconciliation: { matches, exceptions: exceptions.map((x) => ({ reference: x.reference, type: x.type, severity: x.severity, status: x.status })) },
      clearingJournal: journal,
    },
    correlation: {
      requestIds: [...new Set(audit.map((a) => a.requestId).filter(Boolean))],
      eventCorrelationIds: [...new Set(domain.map((d) => d.correlationId).filter(Boolean))],
      traceIds: [...new Set(domain.map((d) => d.traceId).filter(Boolean))],
    },
    domainEvents: domain,
    audit,
  };
}
