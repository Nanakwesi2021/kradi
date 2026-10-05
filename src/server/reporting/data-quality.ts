import "server-only";
import { and, count, eq, gt, isNull, lt, ne, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import {
  customerAccounts,
  ledgerTransactions,
  payments,
  shops,
  syncOperations,
} from "../db/schema";
import type { Actor } from "../auth/context";
import { requireAdminPermission } from "../admin/core";

export interface DataQualityAnomaly {
  check: string;
  severity: "critical" | "warning" | "info";
  description: string;
  count: number;
  sampleIds: string[];
}

export interface DataQualityReport {
  timestamp: string;
  isHealthy: boolean;
  totalChecksRun: number;
  passedChecks: number;
  failedChecks: number;
  anomalies: DataQualityAnomaly[];
}

/**
 * Runs read-only automated data quality integrity checks across the database (§27).
 * Rule: This function NEVER mutates data. It inspects and reports.
 */
export async function runDataQualityAudit(db: Db, actor: Actor): Promise<DataQualityReport> {
  requireAdminPermission(actor, "audit.view");

  const anomalies: DataQualityAnomaly[] = [];
  let checksRun = 0;

  // 1. Check for negative balances on customer accounts
  checksRun++;
  const negativeBalances = await db
    .select({ id: customerAccounts.id, balanceMinor: customerAccounts.balanceMinor })
    .from(customerAccounts)
    .where(lt(customerAccounts.balanceMinor, 0));
  if (negativeBalances.length > 0) {
    anomalies.push({
      check: "negative_customer_balances",
      severity: "critical",
      description: "Customer accounts found with impossible negative balance",
      count: negativeBalances.length,
      sampleIds: negativeBalances.slice(0, 5).map((r) => r.id),
    });
  }

  // 2. Check for balance cache vs ledger transaction summation mismatches
  checksRun++;
  const balanceMismatches = await db
    .select({
      accountId: customerAccounts.id,
      storedBalance: customerAccounts.balanceMinor,
      derivedBalance: sql<number>`coalesce(sum(${ledgerTransactions.effectMinor}), 0)::bigint`,
    })
    .from(customerAccounts)
    .leftJoin(ledgerTransactions, eq(ledgerTransactions.accountId, customerAccounts.id))
    .groupBy(customerAccounts.id, customerAccounts.balanceMinor)
    .having(
      sql`${customerAccounts.balanceMinor} <> coalesce(sum(${ledgerTransactions.effectMinor}), 0)::bigint`,
    );

  if (balanceMismatches.length > 0) {
    anomalies.push({
      check: "ledger_balance_mismatches",
      severity: "critical",
      description: "Customer accounts whose balance does not equal ledger transaction sum",
      count: balanceMismatches.length,
      sampleIds: balanceMismatches.slice(0, 5).map((r) => r.accountId),
    });
  }

  // 3. Orphaned customer accounts (shop does not exist)
  checksRun++;
  const orphanedAccounts = await db
    .select({ id: customerAccounts.id })
    .from(customerAccounts)
    .leftJoin(shops, eq(shops.id, customerAccounts.shopId))
    .where(isNull(shops.id));
  if (orphanedAccounts.length > 0) {
    anomalies.push({
      check: "orphaned_customer_accounts",
      severity: "critical",
      description: "Customer accounts pointing to non-existent shop",
      count: orphanedAccounts.length,
      sampleIds: orphanedAccounts.slice(0, 5).map((r) => r.id),
    });
  }

  // 4. Orphaned ledger transactions (account does not exist)
  checksRun++;
  const orphanedTx = await db
    .select({ id: ledgerTransactions.id })
    .from(ledgerTransactions)
    .leftJoin(customerAccounts, eq(customerAccounts.id, ledgerTransactions.accountId))
    .where(isNull(customerAccounts.id));
  if (orphanedTx.length > 0) {
    anomalies.push({
      check: "orphaned_ledger_transactions",
      severity: "critical",
      description: "Transactions pointing to non-existent customer account",
      count: orphanedTx.length,
      sampleIds: orphanedTx.slice(0, 5).map((r) => r.id),
    });
  }

  // 5. Duplicate operation IDs in sync operations
  checksRun++;
  const duplicateSyncOps = await db
    .select({
      opId: syncOperations.operationId,
      dups: count(),
    })
    .from(syncOperations)
    .groupBy(syncOperations.operationId, syncOperations.shopId)
    .having(gt(count(), 1));
  if (duplicateSyncOps.length > 0) {
    anomalies.push({
      check: "duplicate_sync_operation_ids",
      severity: "critical",
      description: "Duplicate sync operation IDs detected within the same shop",
      count: duplicateSyncOps.length,
      sampleIds: duplicateSyncOps.slice(0, 5).map((r) => r.opId),
    });
  }

  // 6. Payments in succeeded status without ledger transaction ID
  checksRun++;
  const unpostedPayments = await db
    .select({ id: payments.id })
    .from(payments)
    .where(and(eq(payments.status, "succeeded"), isNull(payments.ledgerTransactionId)));
  if (unpostedPayments.length > 0) {
    anomalies.push({
      check: "succeeded_payments_unposted",
      severity: "critical",
      description: "Payments marked succeeded by provider without associated ledger entry",
      count: unpostedPayments.length,
      sampleIds: unpostedPayments.slice(0, 5).map((r) => r.id),
    });
  }

  // 7. Non-MAD currency in ledger transactions
  checksRun++;
  const foreignCurrencyTx = await db
    .select({ id: ledgerTransactions.id })
    .from(ledgerTransactions)
    .where(ne(ledgerTransactions.currency, "MAD"));
  if (foreignCurrencyTx.length > 0) {
    anomalies.push({
      check: "non_mad_currency_transactions",
      severity: "critical",
      description: "Ledger transactions recorded in non-MAD currency",
      count: foreignCurrencyTx.length,
      sampleIds: foreignCurrencyTx.slice(0, 5).map((r) => r.id),
    });
  }

  const failedChecks = anomalies.filter((a) => a.severity === "critical").length;
  const passedChecks = checksRun - failedChecks;

  return {
    timestamp: new Date().toISOString(),
    isHealthy: failedChecks === 0,
    totalChecksRun: checksRun,
    passedChecks,
    failedChecks,
    anomalies,
  };
}
