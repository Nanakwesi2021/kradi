import "server-only";
import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import type { Db, Executor } from "../db/client";
import { adminApprovals, financialReconciliationRuns, reconciliationExceptionEvents, reconciliationExceptions } from "../db/schema";
import { AppError } from "../errors";
import { newReference } from "../secret";
import { log } from "../log";
import { inc } from "../metrics";
import { currentContext } from "../observability/context";
import type { Actor } from "../auth/context";
import { requireAdminPermission } from "../admin/core";
import { getSetting } from "../admin/settings";
import { writeAudit } from "../domain/audit";
import { emit } from "../domain/events";
import { assertTransition, EXCEPTION_TRANSITIONS, type ExceptionStatus } from "./state";

/**
 * Reconciliation exceptions (Phase 17 §16). A mismatch is never fixed by
 * changing the data that disagrees: it becomes an exception with a
 * reference (RCX-…), a severity, the amounts on both sides, an append-only
 * event trail, and a person who resolves or waives it with a written
 * reason. Waiving above the configured threshold needs a second finance
 * admin (four-eyes). Exceptions are never deleted (DB trigger).
 */
export type ExceptionType =
  | "missing_at_provider"
  | "missing_in_kredi"
  | "amount_mismatch"
  | "currency_mismatch"
  | "duplicate_provider_txn"
  | "status_mismatch"
  | "unknown_provider_reference"
  | "delayed_settlement"
  | "unexpected_refund"
  | "unexpected_reversal"
  | "fee_mismatch"
  | "settlement_total_mismatch"
  | "ledger_missing"
  | "refund_mismatch";
export type ExceptionSeverity = "critical" | "high" | "medium" | "low";

export interface NewException {
  type: ExceptionType;
  severity: ExceptionSeverity;
  provider: string;
  runId?: string | null;
  internalReference?: string | null;
  externalReference?: string | null;
  paymentId?: string | null;
  settlementBatchId?: string | null;
  shopId?: string | null;
  amountMinor?: number | null;
  expectedMinor?: number | null;
  detail?: Record<string, unknown>;
}

/** Opens an exception, or refreshes the open one with the same (type, subject): never two open for one problem. */
export async function openException(db: Executor, e: NewException): Promise<{ reference: string; created: boolean }> {
  const dedupeKey = `${e.type}:${e.provider}:${e.internalReference ?? "-"}:${e.externalReference ?? "-"}`;
  const difference = e.amountMinor != null && e.expectedMinor != null ? e.amountMinor - e.expectedMinor : null;
  const [row] = await db
    .insert(reconciliationExceptions)
    .values({
      reference: newReference("RCX"),
      runId: e.runId ?? null,
      type: e.type,
      severity: e.severity,
      provider: e.provider,
      internalReference: e.internalReference ?? null,
      externalReference: e.externalReference ?? null,
      paymentId: e.paymentId ?? null,
      settlementBatchId: e.settlementBatchId ?? null,
      shopId: e.shopId ?? null,
      amountMinor: e.amountMinor ?? null,
      expectedMinor: e.expectedMinor ?? null,
      differenceMinor: difference,
      dedupeKey,
      detail: e.detail ?? {},
    })
    .onConflictDoNothing({ target: reconciliationExceptions.dedupeKey, where: sql`status in ('open','investigating','escalated')` })
    .returning({ id: reconciliationExceptions.id, reference: reconciliationExceptions.reference });
  if (!row) {
    const [existing] = await db
      .select({ reference: reconciliationExceptions.reference })
      .from(reconciliationExceptions)
      .where(and(eq(reconciliationExceptions.dedupeKey, dedupeKey), inArray(reconciliationExceptions.status, ["open", "investigating", "escalated"])))
      .limit(1);
    return { reference: existing?.reference ?? "", created: false };
  }
  await db.insert(reconciliationExceptionEvents).values({ exceptionId: row.id, fromStatus: null, toStatus: "open", note: `${e.type} detected`, requestId: currentContext()?.requestId ?? null });
  await writeAudit(db, { shopId: e.shopId ?? null, actorUserId: null, action: "finance.exception_created", entityType: "reconciliation_exception", entityId: row.id, requestId: currentContext()?.requestId ?? null, metadata: { reference: row.reference, type: e.type, severity: e.severity, provider: e.provider, amountMinor: e.amountMinor ?? null, expectedMinor: e.expectedMinor ?? null } });
  if (e.shopId) {
    await emit(db, { shopId: e.shopId, type: "ReconciliationExceptionCreated", aggregateType: e.paymentId ? "payment" : "reconciliation_exception", aggregateId: e.paymentId ?? row.id, payload: { reference: row.reference, type: e.type, severity: e.severity } });
  }
  inc("finance_exceptions_created");
  // Alert hook (ALERTING_POLICY.md): one error line per NEW exception.
  log.error("finance.reconciliation_exception", { reference: row.reference, type: e.type, severity: e.severity, provider: e.provider, internalReference: e.internalReference ?? null, externalReference: e.externalReference ?? null, differenceMinor: difference });
  return { reference: row.reference, created: true };
}

async function load(db: Executor, reference: string) {
  const [x] = await db.select().from(reconciliationExceptions).where(eq(reconciliationExceptions.reference, reference)).limit(1);
  if (!x) throw new AppError("NOT_FOUND");
  return x;
}

/**
 * Investigate / escalate / resolve / waive. Resolve and waive need a written
 * resolution. A waiver of more than the threshold creates a pending approval
 * instead (status unchanged) that another finance admin decides.
 */
export async function moveException(db: Db, actor: Actor, reference: string, input: { to: ExceptionStatus; note?: string; resolution?: string; assignTo?: string | null }) {
  requireAdminPermission(actor, "finance.reconcile");
  const x = await load(db, reference);
  assertTransition(EXCEPTION_TRANSITIONS, x.status, input.to, "reconciliation_exception");
  const resolution = input.resolution?.trim();
  if ((input.to === "resolved" || input.to === "waived") && (!resolution || resolution.length < 10)) throw new AppError("VALIDATION", { fields: { resolution: "required_min_10" } });
  if (input.to === "waived") {
    const threshold = await getSetting(db, "finance_waiver_approval_threshold_minor");
    if (Math.abs(x.differenceMinor ?? x.amountMinor ?? 0) > threshold) {
      const id = randomUUID();
      try {
        await db.insert(adminApprovals).values({ id, kind: "reconciliation_waiver", targetId: x.id, shopId: x.shopId, payload: { reference, differenceMinor: x.differenceMinor, amountMinor: x.amountMinor }, reason: resolution!, requestedBy: actor.userId, expiresAt: new Date(Date.now() + 72 * 3_600_000) });
      } catch {
        throw new AppError("CONFLICT", { reason: "waiver_pending" });
      }
      await addEvent(db, x, x.status, actor, `waiver requested (approval ${id})`);
      return { reference, status: x.status, approvalId: id, approvalRequired: true as const };
    }
  }
  return applyMove(db, x, input.to, actor, input.note ?? null, resolution ?? null, input.assignTo);
}

async function addEvent(db: Executor, x: { id: string }, to: string, actor: Actor | null, note: string | null, from?: string) {
  await db.insert(reconciliationExceptionEvents).values({ exceptionId: x.id, fromStatus: from ?? null, toStatus: to, actorId: actor?.userId ?? null, note, requestId: actor?.requestId ?? currentContext()?.requestId ?? null });
}

async function applyMove(db: Db, x: typeof reconciliationExceptions.$inferSelect, to: ExceptionStatus, actor: Actor, note: string | null, resolution: string | null, assignTo?: string | null, approvalId?: string) {
  const final = to === "resolved" || to === "waived";
  const [row] = await db
    .update(reconciliationExceptions)
    .set({
      status: to,
      updatedAt: new Date(),
      ...(assignTo !== undefined ? { assignedTo: assignTo } : {}),
      ...(final ? { resolution, resolvedBy: actor.userId, resolvedAt: new Date() } : {}),
      ...(approvalId ? { approvalId } : {}),
    })
    .where(and(eq(reconciliationExceptions.id, x.id), eq(reconciliationExceptions.status, x.status)))
    .returning({ id: reconciliationExceptions.id });
  if (!row) throw new AppError("CONFLICT", { reason: "changed_meanwhile" });
  await addEvent(db, x, to, actor, note ?? resolution, x.status);
  await writeAudit(db, { shopId: x.shopId, actorUserId: actor.userId, action: "finance.exception_status_changed", entityType: "reconciliation_exception", entityId: x.id, requestId: actor.requestId, metadata: { reference: x.reference, from: x.status, to, resolution, approvalId: approvalId ?? null } });
  if (final && x.runId) await settleRunIfDone(db, x.runId);
  return { reference: x.reference, status: to, approvalRequired: false as const };
}

/** Four-eyes decision on a waiver (finance.approve; never one's own request). */
export async function decideWaiver(db: Db, actor: Actor, approvalId: string, decision: "approve" | "reject", note: string) {
  requireAdminPermission(actor, "finance.approve");
  if (!note?.trim()) throw new AppError("VALIDATION", { fields: { note: "required" } });
  const [a] = await db.select().from(adminApprovals).where(and(eq(adminApprovals.id, approvalId), eq(adminApprovals.kind, "reconciliation_waiver"))).limit(1);
  if (!a) throw new AppError("NOT_FOUND");
  if (a.requestedBy === actor.userId) throw new AppError("FORBIDDEN", { reason: "self_approval" });
  const [claimed] = await db
    .update(adminApprovals)
    .set({ status: decision === "approve" ? "executed" : "rejected", decidedBy: actor.userId, decidedAt: new Date(), decisionNote: note.slice(0, 500) })
    .where(and(eq(adminApprovals.id, a.id), eq(adminApprovals.status, "pending")))
    .returning({ id: adminApprovals.id });
  if (!claimed) throw new AppError("CONFLICT", { reason: "decided_meanwhile" });
  const [x] = await db.select().from(reconciliationExceptions).where(eq(reconciliationExceptions.id, a.targetId)).limit(1);
  if (decision === "reject") {
    await addEvent(db, x!, x!.status, actor, `waiver rejected: ${note}`);
    return { reference: x!.reference, status: x!.status };
  }
  // The waiver is recorded as decided by the approver, with the requester's written reason.
  return applyMove(db, x!, "waived", actor, note, a.reason, undefined, a.id);
}

/** A run whose exceptions are all resolved/waived becomes "resolved" (then closable). */
async function settleRunIfDone(db: Executor, runId: string) {
  const [open] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(reconciliationExceptions)
    .where(and(eq(reconciliationExceptions.runId, runId), inArray(reconciliationExceptions.status, ["open", "investigating", "escalated"])));
  if ((open?.n ?? 0) === 0) {
    await db.update(financialReconciliationRuns).set({ status: "resolved" }).where(and(eq(financialReconciliationRuns.id, runId), inArray(financialReconciliationRuns.status, ["exception", "partially_matched"])));
  }
}

export async function listExceptions(db: Executor, opts: { status?: string[]; severity?: string; provider?: string; limit?: number } = {}) {
  const conds: SQL[] = [];
  if (opts.status?.length) conds.push(inArray(reconciliationExceptions.status, opts.status));
  if (opts.severity) conds.push(eq(reconciliationExceptions.severity, opts.severity));
  if (opts.provider) conds.push(eq(reconciliationExceptions.provider, opts.provider));
  return db
    .select()
    .from(reconciliationExceptions)
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(reconciliationExceptions.createdAt))
    .limit(Math.min(opts.limit ?? 100, 500));
}

export async function exceptionDetail(db: Executor, reference: string) {
  const x = await load(db, reference);
  const events = await db.select().from(reconciliationExceptionEvents).where(eq(reconciliationExceptionEvents.exceptionId, x.id)).orderBy(reconciliationExceptionEvents.createdAt);
  return { exception: x, events };
}
