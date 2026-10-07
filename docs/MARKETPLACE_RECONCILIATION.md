# KREDI Phase 21: Marketplace Reconciliation & Invariant Verification

## 1. Objectives & Principles

In high-volume B2B commerce, reconciliation ensures that marketplace transactions balance perfectly against commercial payments, inventory receipts, and platform commission obligations.

### Invariants:
1. **Commercial Integrity**: Every completed marketplace order must have an associated, verified commercial transaction or payment record.
2. **Platform Commission Integrity**: Every eligible commission record matches the exact basis points formula (`totalMinor * rateBps / 10000`) without rounding drift.
3. **Double-Entry Financial Invariant**: Marketplace operations must **never directly touch Domain A tables** (`ledger_transactions`). Any financial consequence is mediated strictly by authoritative domain payment services.

---

## 2. Automated Reconciliation Checks

The reconciliation service runs periodic integrity verifications:

```typescript
export async function reconcileMarketplaceOrders(): Promise<ReconciliationReport> {
  // 1. Check for Completed Orders without Commissions
  const uncommissioned = await db
    .select({ count: sql<number>`count(*)` })
    .from(marketplaceOrders)
    .leftJoin(marketplaceCommissions, eq(marketplaceOrders.id, marketplaceCommissions.orderId))
    .where(and(
      eq(marketplaceOrders.status, 'completed'),
      isNull(marketplaceCommissions.id)
    ));

  // 2. Check for Commission Math Drift
  const driftedCommissions = await db
    .select()
    .from(marketplaceCommissions)
    .where(sql`commission_minor != round((order_total_minor * rate_bps)::numeric / 10000)`);

  // 3. Check for Direct Ledger Contamination
  // Asserts that no ledger_transactions rows carry direct marketplace source IDs
  const invalidLedgerRefs = await db
    .select({ count: sql<number>`count(*)` })
    .from(ledgerTransactions)
    .where(sql`source_id LIKE 'mp_ord_%' OR source_id LIKE 'mp_comm_%'`);

  return {
    uncommissionedCount: Number(uncommissioned[0]?.count ?? 0),
    driftedCount: driftedCommissions.length,
    invalidLedgerCount: Number(invalidLedgerRefs[0]?.count ?? 0),
    timestamp: new Date().toISOString(),
    status: (uncommissioned[0]?.count === 0 && driftedCommissions.length === 0 && invalidLedgerRefs[0]?.count === 0) 
      ? 'HEALTHY' 
      : 'ANOMALY_DETECTED'
  };
}
```

---

## 3. Discrepancy Escalation Protocol

If any anomaly is detected during scheduled reconciliation:
1. An alert is dispatched to the Platform Admin operations queue.
2. The affected marketplace order is flagged for manual review (`marketplace_orders.status = 'disputed'`).
3. Automated settlement batches for the provider are temporarily paused until resolved by an authorized administrator.
4. Financial corrections follow the strict Phase 5 / Phase 17 refund and credit note workflow—no silent ledger edits.
