import "server-only";
import { and, asc, desc, eq, gt, gte, sql, type SQL } from "drizzle-orm";
import type { Db, Executor } from "../db/client";
import { auditLogs, customerAccounts, ledgerTransactions, reconciliationFindings, reconciliationRuns } from "../db/schema";
import { AppError } from "../errors";
import type { Actor } from "../auth/context";
import { requireAdminPermission } from "../admin/core";
import { writeAudit } from "./audit";
import { getTransaction } from "./ledger";
import { log } from "../log";

/**
 * Reconciliation (Phase 3 §12, §44). For every account it computes, from the
 * ledger alone:
 *   1. the sum of posted effects (independent of any cached value), and
 *   2. the running-balance chain (seq 1..n, each balance_after = previous + effect),
 * and compares them with the cached `customer_accounts.balance_minor`.
 *
 * Results are stored (reconciliation_runs / reconciliation_findings) and a
 * mismatch is logged at error level. Nothing is ever repaired automatically:
 * a mismatch is an incident to investigate, not a number to overwrite.
 *
 * Platform admins only. Never exposed to merchants.
 */
export interface AccountCheck {
  shopId: string;
  accountId: string;
  storedBalanceMinor: number;
  ledgerBalanceMinor: number;
  chainBreakSeq: number | null;
  result: "match" | "mismatch";
  detail: string | null;
}

const BATCH = 500;

export async function checkAccount(db: Executor, account: { id: string; shopId: string; balanceMinor: number }): Promise<AccountCheck> {
  const [sum] = await db
    .select({ s: sql<string>`coalesce(sum(${ledgerTransactions.effectMinor}), 0)` })
    .from(ledgerTransactions)
    .where(and(eq(ledgerTransactions.accountId, account.id), eq(ledgerTransactions.status, "posted")));
  const ledgerBalance = Number(sum?.s ?? 0);

  // Walk the chain in pages; stop at the first break.
  let prevBalance = 0;
  let expectedSeq = 1;
  let chainBreakSeq: number | null = null;
  let detail: string | null = null;
  for (;;) {
    const rows = await db
      .select({ seq: ledgerTransactions.accountSeq, effect: ledgerTransactions.effectMinor, after: ledgerTransactions.balanceAfterMinor })
      .from(ledgerTransactions)
      .where(and(eq(ledgerTransactions.accountId, account.id), gte(ledgerTransactions.accountSeq, expectedSeq)))
      .orderBy(asc(ledgerTransactions.accountSeq))
      .limit(BATCH);
    for (const r of rows) {
      if (r.seq !== expectedSeq) {
        chainBreakSeq = expectedSeq;
        detail = `gap: expected seq ${expectedSeq}, found ${r.seq}`;
        break;
      }
      if (r.after !== prevBalance + r.effect) {
        chainBreakSeq = r.seq;
        detail = `seq ${r.seq}: balance_after ${r.after} ≠ ${prevBalance} + ${r.effect}`;
        break;
      }
      prevBalance = r.after;
      expectedSeq += 1;
    }
    if (chainBreakSeq !== null || rows.length < BATCH) break;
  }

  const problems: string[] = [];
  if (ledgerBalance !== account.balanceMinor) problems.push(`stored ${account.balanceMinor} ≠ ledger sum ${ledgerBalance}`);
  if (chainBreakSeq === null && prevBalance !== ledgerBalance) problems.push(`chain end ${prevBalance} ≠ ledger sum ${ledgerBalance}`);
  if (detail) problems.push(detail);
  return {
    shopId: account.shopId,
    accountId: account.id,
    storedBalanceMinor: account.balanceMinor,
    ledgerBalanceMinor: ledgerBalance,
    chainBreakSeq,
    result: problems.length ? "mismatch" : "match",
    detail: problems.length ? problems.join("; ") : null,
  };
}

export async function runReconciliation(db: Db, actor: Actor, scope: { shopId?: string } = {}) {
  requireAdminPermission(actor, "ledger.reconcile");
  const startedAt = new Date();
  const checks: AccountCheck[] = [];
  let cursor: string | null = null;
  for (;;) {
    const conds: SQL[] = [
      ...(scope.shopId ? [eq(customerAccounts.shopId, scope.shopId)] : []),
      ...(cursor ? [gt(customerAccounts.id, cursor)] : []),
    ];
    const accounts: { id: string; shopId: string; balanceMinor: number }[] = await db
      .select({ id: customerAccounts.id, shopId: customerAccounts.shopId, balanceMinor: customerAccounts.balanceMinor })
      .from(customerAccounts)
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(asc(customerAccounts.id))
      .limit(BATCH);
    for (const a of accounts) checks.push(await checkAccount(db, a));
    if (accounts.length < BATCH) break;
    cursor = accounts[accounts.length - 1]!.id;
  }
  const mismatches = checks.filter((c) => c.result === "mismatch");
  const [run] = await db
    .insert(reconciliationRuns)
    .values({
      scope: scope.shopId ?? "all",
      startedBy: actor.userId,
      accountsChecked: checks.length,
      mismatches: mismatches.length,
      startedAt,
      finishedAt: new Date(),
    })
    .returning();
  // Only mismatches are stored row by row (matches are summarised in the run).
  if (mismatches.length) {
    await db.insert(reconciliationFindings).values(mismatches.map((m) => ({ runId: run!.id, ...m })));
    log.error("reconciliation.mismatch", { runId: run!.id, count: mismatches.length, accounts: mismatches.slice(0, 20).map((m) => m.accountId) });
  }
  await writeAudit(db, {
    shopId: scope.shopId ?? null,
    actorUserId: actor.userId,
    action: "admin.reconciliation_run",
    entityType: "reconciliation_run",
    entityId: run!.id,
    requestId: actor.requestId,
    metadata: { accountsChecked: checks.length, mismatches: mismatches.length },
  });
  return { runId: run!.id, accountsChecked: checks.length, mismatches };
}

/** Admin: everything about one transaction by human reference, with its audit trail. */
export async function adminLookupReference(db: Db, actor: Actor, reference: string) {
  requireAdminPermission(actor, "transaction.view");
  const ref = reference.trim().toUpperCase();
  const [row] = await db.select({ id: ledgerTransactions.id, shopId: ledgerTransactions.shopId }).from(ledgerTransactions).where(eq(ledgerTransactions.reference, ref)).limit(1);
  if (!row) throw new AppError("NOT_FOUND");
  const tx = await getTransaction(db, row.shopId, row.id);
  const audit = await db
    .select({ action: auditLogs.action, actorUserId: auditLogs.actorUserId, requestId: auditLogs.requestId, metadata: auditLogs.metadata, createdAt: auditLogs.createdAt })
    .from(auditLogs)
    .where(sql`${auditLogs.entityId} = ${row.id} or ${auditLogs.metadata} ->> 'reference' = ${ref} or ${auditLogs.metadata} ->> 'originalReference' = ${ref}`)
    .orderBy(asc(auditLogs.createdAt))
    .limit(500);
  await writeAudit(db, { shopId: row.shopId, actorUserId: actor.userId, action: "admin.lookup", entityType: "ledger_transaction", entityId: row.id, requestId: actor.requestId, metadata: { reference: ref } });
  return { transaction: tx, shopId: row.shopId, audit };
}

/** Admin: idempotency investigation (what happened to operation X in shop Y). */
export async function adminLookupOperation(db: Db, actor: Actor, shopId: string, operationId: string) {
  requireAdminPermission(actor, "transaction.view");
  const [posted] = await db
    .select({ id: ledgerTransactions.id, reference: ledgerTransactions.reference, createdAt: ledgerTransactions.createdAt })
    .from(ledgerTransactions)
    .where(and(eq(ledgerTransactions.shopId, shopId), eq(ledgerTransactions.clientOperationId, operationId)))
    .limit(1);
  const events = await db
    .select({ action: auditLogs.action, metadata: auditLogs.metadata, requestId: auditLogs.requestId, createdAt: auditLogs.createdAt })
    .from(auditLogs)
    .where(and(eq(auditLogs.shopId, shopId), sql`${auditLogs.metadata} ->> 'operationId' = ${operationId}`))
    .orderBy(asc(auditLogs.createdAt))
    .limit(500);
  await writeAudit(db, { shopId, actorUserId: actor.userId, action: "admin.lookup", entityType: "operation", entityId: operationId, requestId: actor.requestId });
  return { posted: posted ?? null, events };
}

/** Admin: recent rejected financial operations (TRANSACTION_REJECTED). */
export async function adminRecentRejections(db: Db, actor: Actor, opts: { shopId?: string; limit?: number } = {}) {
  requireAdminPermission(actor, "transaction.view");
  return db
    .select({ shopId: auditLogs.shopId, actorUserId: auditLogs.actorUserId, metadata: auditLogs.metadata, requestId: auditLogs.requestId, createdAt: auditLogs.createdAt })
    .from(auditLogs)
    .where(and(eq(auditLogs.action, "transaction.rejected"), ...(opts.shopId ? [eq(auditLogs.shopId, opts.shopId)] : [])))
    .orderBy(desc(auditLogs.createdAt))
    .limit(Math.min(opts.limit ?? 50, 200));
}
