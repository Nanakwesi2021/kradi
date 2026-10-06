import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, gte, inArray, lt, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Db, Executor } from "../db/client";
import { adminApprovals, auditLogs, customerAccounts, ledgerTransactions, merchants, notifications, payments, shops, syncOperations, users } from "../db/schema";
import { AppError } from "../errors";
import type { Actor, MerchantContext } from "../auth/context";
import { reverseTransaction } from "../domain/ledger";
import { writeAudit } from "../domain/audit";
import { adminAudit, authorizeAdmin, requireAdminPermission, requireReason } from "./core";
import { getSetting } from "./settings";
import { ADMIN_PAGE, accountRef, dayRange, decodeCursor, encodeCursor, merchantRef } from "./util";

const reversal = alias(ledgerTransactions, "reversal");

export interface TxSearch {
  reference?: string;
  merchantId?: string;
  shopId?: string;
  accountId?: string;
  type?: string;
  status?: string;
  source?: string;
  from?: string;
  to?: string;
  cursor?: string | null;
  limit?: number;
}

const UUID = /^[0-9a-f-]{36}$/;
const TYPES = ["credit", "payment", "reversal", "adjustment"] as const;
const SOURCES = ["merchant_app", "offline_sync", "customer_app", "payment_provider", "admin_correction"] as const;

/**
 * Global transaction search (Phase 7 §20). Dates are days in the platform
 * reporting timezone (shown on screen). Status is derived exactly like the
 * merchant app: "reversed" when a reversal row points at the transaction.
 */
export async function searchTransactions(db: Db, actor: Actor, s: TxSearch) {
  requireAdminPermission(actor, "transaction.view");
  const tz = await getSetting(db, "reporting_timezone");
  const conds: SQL[] = [];
  if (s.reference?.trim()) conds.push(eq(ledgerTransactions.reference, s.reference.trim().toUpperCase().slice(0, 20)));
  if (s.merchantId && UUID.test(s.merchantId)) conds.push(eq(shops.merchantId, s.merchantId));
  if (s.shopId && UUID.test(s.shopId)) conds.push(eq(ledgerTransactions.shopId, s.shopId));
  if (s.accountId && UUID.test(s.accountId)) conds.push(eq(ledgerTransactions.accountId, s.accountId));
  if (s.type && (TYPES as readonly string[]).includes(s.type)) conds.push(eq(ledgerTransactions.type, s.type as (typeof TYPES)[number]));
  if (s.source && (SOURCES as readonly string[]).includes(s.source)) conds.push(eq(ledgerTransactions.source, s.source as (typeof SOURCES)[number]));
  if (s.status === "reversed") conds.push(sql`${reversal.id} is not null`);
  if (s.status === "posted") conds.push(sql`${reversal.id} is null`);
  const r = dayRange(s.from, s.to, tz);
  if (r.start) conds.push(gte(ledgerTransactions.createdAt, r.start));
  if (r.end) conds.push(lt(ledgerTransactions.createdAt, r.end));
  const cur = decodeCursor(s.cursor);
  if (cur) conds.push(or(lt(ledgerTransactions.createdAt, new Date(cur.at)), and(eq(ledgerTransactions.createdAt, new Date(cur.at)), lt(ledgerTransactions.id, cur.id)))!);
  const limit = Math.min(s.limit ?? ADMIN_PAGE, 100);
  const rows = await db
    .select({
      id: ledgerTransactions.id,
      reference: ledgerTransactions.reference,
      type: ledgerTransactions.type,
      amountMinor: ledgerTransactions.amountMinor,
      currency: ledgerTransactions.currency,
      source: ledgerTransactions.source,
      createdAt: ledgerTransactions.createdAt,
      reversedBy: reversal.reference,
      shopId: shops.id,
      shopName: shops.name,
      merchantId: shops.merchantId,
      customerName: customerAccounts.displayName,
      accountId: customerAccounts.id,
      actorName: users.name,
    })
    .from(ledgerTransactions)
    .innerJoin(shops, eq(shops.id, ledgerTransactions.shopId))
    .innerJoin(customerAccounts, eq(customerAccounts.id, ledgerTransactions.accountId))
    .leftJoin(users, eq(users.id, ledgerTransactions.createdBy))
    .leftJoin(reversal, eq(reversal.reversesTransactionId, ledgerTransactions.id))
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(ledgerTransactions.createdAt), desc(ledgerTransactions.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  return {
    timezone: tz,
    items: page.map((x) => ({ ...x, status: x.reversedBy ? ("reversed" as const) : ("posted" as const), merchantReference: merchantRef(x.merchantId), accountReference: accountRef(x.accountId) })),
    next: rows.length > limit ? encodeCursor(page[page.length - 1]!.createdAt, page[page.length - 1]!.id) : null,
  };
}

/** Transaction with its ledger state, reversal links, payment, audit, messages and sync record (§21). */
export async function transactionDetail(db: Db, actor: Actor, transactionId: string) {
  const [t] = await db
    .select({ tx: ledgerTransactions, shopName: shops.name, merchantId: shops.merchantId, merchantName: merchants.businessName, customerName: customerAccounts.displayName, actorName: users.name })
    .from(ledgerTransactions)
    .innerJoin(shops, eq(shops.id, ledgerTransactions.shopId))
    .innerJoin(merchants, eq(merchants.id, shops.merchantId))
    .innerJoin(customerAccounts, eq(customerAccounts.id, ledgerTransactions.accountId))
    .leftJoin(users, eq(users.id, ledgerTransactions.createdBy))
    .where(eq(ledgerTransactions.id, transactionId));
  const admin = await authorizeAdmin(db, actor, "transaction.view", { entityType: "ledger_transaction", entityId: transactionId, shopId: t?.tx.shopId });
  if (!t) throw new AppError("NOT_FOUND");
  const tx = t.tx;
  const [reversedBy] = await db.select({ id: ledgerTransactions.id, reference: ledgerTransactions.reference, source: ledgerTransactions.source, createdAt: ledgerTransactions.createdAt }).from(ledgerTransactions).where(eq(ledgerTransactions.reversesTransactionId, tx.id));
  const [reverses] = tx.reversesTransactionId
    ? await db.select({ id: ledgerTransactions.id, reference: ledgerTransactions.reference }).from(ledgerTransactions).where(eq(ledgerTransactions.id, tx.reversesTransactionId))
    : [];
  const pays = await db.select({ id: payments.id, provider: payments.provider, providerReference: payments.providerReference, status: payments.status, amountMinor: payments.amountMinor }).from(payments).where(eq(payments.ledgerTransactionId, tx.id));
  const audit = await db
    .select({ action: auditLogs.action, actorUserId: auditLogs.actorUserId, requestId: auditLogs.requestId, metadata: auditLogs.metadata, createdAt: auditLogs.createdAt })
    .from(auditLogs)
    .where(or(eq(auditLogs.entityId, tx.id), sql`${auditLogs.metadata} ->> 'reference' = ${tx.reference}`, sql`${auditLogs.metadata} ->> 'operationId' = ${tx.clientOperationId}`))
    .orderBy(asc(auditLogs.createdAt))
    .limit(100);
  const notes = await db.select({ id: notifications.id, template: notifications.template, channel: notifications.channel, status: notifications.status, attempts: notifications.attempts, createdAt: notifications.createdAt }).from(notifications).where(eq(notifications.transactionId, tx.id));
  const [sync] = await db
    .select({ id: syncOperations.id, deviceId: syncOperations.deviceId, status: syncOperations.status, receiveCount: syncOperations.receiveCount, clientRecordedAt: syncOperations.clientRecordedAt, firstReceivedAt: syncOperations.firstReceivedAt })
    .from(syncOperations)
    .where(and(eq(syncOperations.shopId, tx.shopId), eq(syncOperations.operationId, tx.clientOperationId)));
  const corrections = await db.select().from(adminApprovals).where(and(eq(adminApprovals.kind, "transaction_correction"), eq(adminApprovals.targetId, tx.id))).orderBy(desc(adminApprovals.requestedAt));
  await adminAudit(db, admin, { action: "admin.viewed", permission: "transaction.view", entityType: "ledger_transaction", entityId: tx.id, shopId: tx.shopId });
  return {
    transaction: {
      id: tx.id,
      reference: tx.reference,
      type: tx.type,
      status: reversedBy ? "reversed" : "posted",
      amountMinor: tx.amountMinor,
      effectMinor: tx.effectMinor,
      balanceAfterMinor: tx.balanceAfterMinor,
      currency: tx.currency,
      source: tx.source,
      reason: tx.reason,
      paymentMethod: tx.paymentMethod,
      createdAt: tx.createdAt,
      clientRecordedAt: tx.clientRecordedAt,
      actorName: t.actorName,
    },
    shop: { id: tx.shopId, name: t.shopName },
    merchant: { id: t.merchantId, reference: merchantRef(t.merchantId), name: t.merchantName },
    customer: { id: tx.accountId, reference: accountRef(tx.accountId), name: t.customerName },
    reversedBy: reversedBy ?? null,
    reverses: reverses ?? null,
    payments: pays,
    audit,
    notifications: notes,
    sync: sync ?? null,
    corrections,
    correctable: !reversedBy && tx.type !== "reversal" && !corrections.some((c) => c.status === "pending"),
  };
}

// ---------------------------------------------------------------- corrections (§22–23)

export const CORRECTION_TTL_MS = 24 * 3_600_000;
export type CorrectionReason = "wrong_amount" | "wrong_customer" | "duplicate" | "other";

/**
 * A financial correction is a compensating ledger event, never an edit
 * (§22, §80). Two people: one requests (with reason), another approves; only
 * then is the reversal posted through the Phase 3 engine, with source
 * admin_correction and the approval id as its idempotency key.
 */
export async function requestCorrection(
  db: Db,
  actor: Actor,
  transactionId: string,
  input: { kind: CorrectionReason; replacementAmountMinor?: number; reason: string },
) {
  const [tx] = await db.select({ id: ledgerTransactions.id, shopId: ledgerTransactions.shopId, type: ledgerTransactions.type, reference: ledgerTransactions.reference, amountMinor: ledgerTransactions.amountMinor }).from(ledgerTransactions).where(eq(ledgerTransactions.id, transactionId));
  const admin = await authorizeAdmin(db, actor, "transaction.correct.request", { entityType: "ledger_transaction", entityId: transactionId, shopId: tx?.shopId });
  const reason = requireReason(input.reason);
  if (!tx) throw new AppError("NOT_FOUND");
  if (tx.type === "reversal") throw new AppError("CANNOT_REVERSE");
  const [rev] = await db.select({ id: ledgerTransactions.id }).from(ledgerTransactions).where(eq(ledgerTransactions.reversesTransactionId, tx.id));
  if (rev) throw new AppError("ALREADY_REVERSED");
  if (input.replacementAmountMinor !== undefined && (input.kind !== "wrong_amount" || !Number.isInteger(input.replacementAmountMinor) || input.replacementAmountMinor <= 0)) {
    throw new AppError("VALIDATION", { fields: { replacementAmountMinor: "invalid" } });
  }
  const id = randomUUID();
  try {
    await db.insert(adminApprovals).values({
      id,
      kind: "transaction_correction",
      shopId: tx.shopId,
      targetId: tx.id,
      payload: { kind: input.kind, replacementAmountMinor: input.replacementAmountMinor ?? null, reference: tx.reference, amountMinor: tx.amountMinor },
      reason,
      requestedBy: admin.userId,
      expiresAt: new Date(Date.now() + CORRECTION_TTL_MS),
    });
  } catch (e) {
    if (String((e as { cause?: { code?: string } }).cause?.code ?? (e as { code?: string }).code) === "23505") throw new AppError("CONFLICT", { reason: "correction_pending" });
    throw e;
  }
  await adminAudit(db, admin, { action: "admin.correction_requested", permission: "transaction.correct.request", entityType: "ledger_transaction", entityId: tx.id, shopId: tx.shopId, reason, metadata: { approvalId: id, kind: input.kind, reference: tx.reference } });
  return { id, status: "pending" as const };
}

async function correctionContext(db: Executor, shopId: string, adminUserId: string, requestId: string): Promise<MerchantContext> {
  const [row] = await db.select().from(shops).where(eq(shops.id, shopId));
  if (!row) throw new AppError("NOT_FOUND");
  // The approved correction is posted whatever the merchant's status: a
  // suspended merchant's mistakes must still be fixable. The ledger's own
  // checks (amounts, chain, no negative balance, idempotency) all apply.
  return {
    userId: adminUserId,
    phone: "",
    name: "KREDI",
    locale: "en",
    adminRole: null,
    sessionId: "",
    requestId,
    role: "owner",
    staffName: "KREDI",
    shop: {
      id: row.id,
      name: row.name,
      merchantId: row.merchantId,
      currency: "MAD",
      timezone: row.timezone,
      defaultCreditLimitMinor: row.defaultCreditLimitMinor,
      overdueAfterDays: row.overdueAfterDays,
      allowOwnerOverLimit: row.allowOwnerOverLimit,
      notifyCustomers: row.notifyCustomers,
      maxTransactionMinor: row.maxTransactionMinor,
      status: "active",
    },
  };
}

async function pendingApproval(db: Executor, approvalId: string) {
  const [a] = await db.select().from(adminApprovals).where(eq(adminApprovals.id, approvalId));
  if (!a || a.kind !== "transaction_correction") throw new AppError("NOT_FOUND");
  if (a.status === "pending" && a.expiresAt.getTime() < Date.now()) {
    await db.update(adminApprovals).set({ status: "expired" }).where(and(eq(adminApprovals.id, a.id), eq(adminApprovals.status, "pending")));
    throw new AppError("CONFLICT", { reason: "expired" });
  }
  if (a.status !== "pending") throw new AppError("CONFLICT", { reason: a.status });
  return a;
}

export async function approveCorrection(db: Db, actor: Actor, approvalId: string, note?: string) {
  const a0 = await db.select({ shopId: adminApprovals.shopId }).from(adminApprovals).where(eq(adminApprovals.id, approvalId));
  const admin = await authorizeAdmin(db, actor, "transaction.correct.approve", { entityType: "admin_approval", entityId: approvalId, shopId: a0[0]?.shopId });
  const a = await pendingApproval(db, approvalId);
  if (a.requestedBy === admin.userId) {
    await adminAudit(db, admin, { action: "admin.denied", permission: "transaction.correct.approve", entityType: "admin_approval", entityId: a.id, shopId: a.shopId, result: "failed", metadata: { code: "SELF_APPROVAL" } });
    throw new AppError("FORBIDDEN", { reason: "self_approval" });
  }
  // Claim the decision first (compare-and-set): two approvers cannot both execute. "executing" until the
  // reversal exists (Phase 17): a crash in between is finished by recoverExecutingCorrections, same key.
  const claimed = await db
    .update(adminApprovals)
    .set({ decidedBy: admin.userId, decidedAt: new Date(), decisionNote: note?.slice(0, 500) ?? null, status: "executing" })
    .where(and(eq(adminApprovals.id, a.id), eq(adminApprovals.status, "pending")))
    .returning({ id: adminApprovals.id });
  if (!claimed.length) throw new AppError("CONFLICT", { reason: "decided_meanwhile" });
  const p = a.payload as { kind: CorrectionReason; replacementAmountMinor: number | null };
  try {
    const ctx = await correctionContext(db, a.shopId!, admin.userId, admin.requestId);
    const result = await reverseTransaction(
      db,
      ctx,
      a.targetId,
      { reason: p.kind, comment: `KREDI correction: ${a.reason}`.slice(0, 200), operationId: a.id, ...(p.replacementAmountMinor ? { replacementAmountMinor: p.replacementAmountMinor } : {}) },
      "admin_correction",
    );
    const out = { reversalId: result.transaction.id, reference: result.transaction.reference, replacementReference: result.replacement?.reference ?? null };
    await db.update(adminApprovals).set({ status: "executed", result: out }).where(and(eq(adminApprovals.id, a.id), eq(adminApprovals.status, "executing")));
    await adminAudit(db, admin, {
      action: "admin.correction_approved",
      permission: "transaction.correct.approve",
      entityType: "ledger_transaction",
      entityId: a.targetId,
      shopId: a.shopId,
      reason: a.reason,
      metadata: { approvalId: a.id, requestedBy: a.requestedBy, reference: out.reference, note: note ?? null },
    });
    return { id: a.id, status: "executed" as const, ...out };
  } catch (e) {
    const code = e instanceof AppError ? e.code : "INTERNAL";
    await db.update(adminApprovals).set({ status: "failed", result: { error: code } }).where(eq(adminApprovals.id, a.id));
    await adminAudit(db, admin, { action: "admin.correction_failed", permission: "transaction.correct.approve", entityType: "ledger_transaction", entityId: a.targetId, shopId: a.shopId, result: "failed", metadata: { approvalId: a.id, code } });
    throw e;
  }
}

/**
 * Recovery (finance job): an approved correction whose process died between
 * the claim and the reversal is executed again with the SAME operation id
 * (the approval id): the ledger either posts it once or replays it.
 */
export async function recoverExecutingCorrections(db: Db, opts: { olderThanMs?: number } = {}) {
  const stuck = await db
    .select()
    .from(adminApprovals)
    .where(and(eq(adminApprovals.kind, "transaction_correction"), eq(adminApprovals.status, "executing"), lt(adminApprovals.decidedAt, new Date(Date.now() - (opts.olderThanMs ?? 300_000)))))
    .limit(20);
  let recovered = 0;
  for (const a of stuck) {
    const p = a.payload as { kind: CorrectionReason; replacementAmountMinor: number | null };
    try {
      const ctx = await correctionContext(db, a.shopId!, a.decidedBy!, randomUUID());
      const result = await reverseTransaction(
        db,
        ctx,
        a.targetId,
        { reason: p.kind, comment: `KREDI correction: ${a.reason}`.slice(0, 200), operationId: a.id, ...(p.replacementAmountMinor ? { replacementAmountMinor: p.replacementAmountMinor } : {}) },
        "admin_correction",
      );
      const out = { reversalId: result.transaction.id, reference: result.transaction.reference, replacementReference: result.replacement?.reference ?? null, recovered: true };
      await db.update(adminApprovals).set({ status: "executed", result: out }).where(and(eq(adminApprovals.id, a.id), eq(adminApprovals.status, "executing")));
      await writeAudit(db, { shopId: a.shopId, actorUserId: null, action: "admin.correction_recovered", entityType: "admin_approval", entityId: a.id, metadata: { reference: out.reference } });
      recovered++;
    } catch (e) {
      const code = e instanceof AppError ? e.code : "INTERNAL";
      await db.update(adminApprovals).set({ status: "failed", result: { error: code, recovered: true } }).where(and(eq(adminApprovals.id, a.id), eq(adminApprovals.status, "executing")));
    }
  }
  return { checked: stuck.length, recovered };
}

export async function rejectCorrection(db: Db, actor: Actor, approvalId: string, note: string) {
  const admin = await authorizeAdmin(db, actor, "transaction.correct.approve", { entityType: "admin_approval", entityId: approvalId });
  const reason = requireReason(note);
  const a = await pendingApproval(db, approvalId);
  const done = await db
    .update(adminApprovals)
    .set({ status: "rejected", decidedBy: a.requestedBy === admin.userId ? null : admin.userId, decidedAt: new Date(), decisionNote: reason })
    .where(and(eq(adminApprovals.id, a.id), eq(adminApprovals.status, "pending")))
    .returning({ id: adminApprovals.id });
  if (!done.length) throw new AppError("CONFLICT", { reason: "decided_meanwhile" });
  await adminAudit(db, admin, { action: a.requestedBy === admin.userId ? "admin.correction_cancelled" : "admin.correction_rejected", permission: "transaction.correct.approve", entityType: "ledger_transaction", entityId: a.targetId, shopId: a.shopId, reason, metadata: { approvalId: a.id } });
  return { id: a.id, status: "rejected" as const };
}

export async function listCorrections(db: Db, actor: Actor, status?: string) {
  requireAdminPermission(actor, "transaction.view");
  await db.update(adminApprovals).set({ status: "expired" }).where(and(eq(adminApprovals.status, "pending"), lt(adminApprovals.expiresAt, new Date())));
  return db
    .select()
    .from(adminApprovals)
    .where(and(eq(adminApprovals.kind, "transaction_correction"), status ? eq(adminApprovals.status, status) : inArray(adminApprovals.status, ["pending", "executing", "executed", "rejected", "failed", "expired", "cancelled"])))
    .orderBy(desc(adminApprovals.requestedAt))
    .limit(100);
}
