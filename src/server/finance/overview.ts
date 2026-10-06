import "server-only";
import { desc, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { adminApprovals, financialReconciliationRuns, merchants, reconciliationExceptions, settlementBatches, settlementItems } from "../db/schema";
import { isEnabled } from "../admin/flags";
import { getPaymentProvider } from "@/integrations/payments/provider";
import { listFeeSchedules } from "./fees";
import { listPeriods, trialBalance } from "./journal";

/** One read for the finance dashboard (Phase 17 §40). Platform scope, finance.view. */
export async function financeOverview(db: Db) {
  const provider = getPaymentProvider();
  const [enabled, runs, exceptionCounts, openExceptions, batches, tb, fees, periods, approvals] = await Promise.all([
    isEnabled(db, "finance_infrastructure"),
    db.select().from(financialReconciliationRuns).orderBy(desc(financialReconciliationRuns.startedAt)).limit(15),
    db
      .select({ status: reconciliationExceptions.status, severity: reconciliationExceptions.severity, n: sql<number>`count(*)::int`, diff: sql<string>`coalesce(sum(abs(${reconciliationExceptions.differenceMinor})), 0)::text` })
      .from(reconciliationExceptions)
      .groupBy(reconciliationExceptions.status, reconciliationExceptions.severity),
    db
      .select()
      .from(reconciliationExceptions)
      .where(inArray(reconciliationExceptions.status, ["open", "investigating", "escalated"]))
      .orderBy(sql`case ${reconciliationExceptions.severity} when 'critical' then 0 when 'high' then 1 when 'medium' then 2 else 3 end`, desc(reconciliationExceptions.createdAt))
      .limit(50),
    db.select().from(settlementBatches).orderBy(desc(settlementBatches.createdAt)).limit(15),
    trialBalance(db),
    listFeeSchedules(db),
    listPeriods(db),
    db.select().from(adminApprovals).where(inArray(adminApprovals.kind, ["reconciliation_waiver", "settlement_adjustment"])).orderBy(desc(adminApprovals.requestedAt)).limit(20),
  ]);
  const ids = batches.map((b) => b.id);
  const present = ids.length
    ? await db.selectDistinct({ batchId: settlementItems.batchId, merchantId: merchants.id, name: merchants.businessName }).from(settlementItems).innerJoin(merchants, eq(merchants.id, settlementItems.merchantId)).where(inArray(settlementItems.batchId, ids))
    : [];
  const receivable = tb.accounts.filter((a) => a.kind === "provider_receivable").reduce((s, a) => s + a.balanceMinor, 0);
  return {
    infrastructure: { enabled, provider: provider?.name ?? null, testMode: provider?.testMode ?? null, statements: Boolean(provider?.listTransactions), settlements: Boolean(provider?.listSettlements) },
    runs,
    exceptions: { counts: exceptionCounts.map((c) => ({ ...c, diff: Number(c.diff) })), open: openExceptions },
    batches: batches.map((b) => ({ ...b, merchants: present.filter((m) => m.batchId === b.id).map(({ merchantId, name }) => ({ id: merchantId, name })) })),
    journal: { balanced: tb.balanced, totalDebits: tb.totalDebits, totalCredits: tb.totalCredits, accounts: tb.accounts.length, openProviderReceivableMinor: receivable },
    fees,
    periods,
    approvals,
  };
}
