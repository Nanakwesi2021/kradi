# PHASE 25: PAYMENT GATEWAY INTEGRATION & FINANCIAL TRANSACTION VERIFICATION
## PAYMENT RECONCILIATION & FINANCIAL DISCREPANCY MANAGEMENT

**Execution Platform:** Antigravity  
**Target Market:** Morocco  
**Primary Currency:** MAD (Moroccan Dirham)  
**Status:** Canonical Financial Reconciliation Specification  

---

## 1. Principles of Financial Reconciliation

Payment reconciliation in KREDI operates under a strict, non-negotiable rule:
> **The reconciliation engine is strictly diagnostic and read-only. It identifies, records, and alerts on discrepancies, but NEVER silently alters, repairs, or rewrites financial records to force a match.**

Reconciliation spans two layers:
1. **Intra-Day Transaction Diagnostics (`reconcilePayments`):** Validates individual payments across KREDI internal status, authoritative provider status, and ledger transaction postings.
2. **Daily Clearing & Settlement Reconciliation (`runPaymentReconciliation`):** Ingests official Payzone daily statement lines and settlement payout batches, cross-referencing them against KREDI's clearing journal and versioned fee schedules.

---

## 2. Discrepancy Classification & Severity Taxonomy

| Discrepancy Kind | Description | Severity | Automated Action |
|---|---|---|---|
| `provider_unreachable` | Payzone API timed out or returned HTTP 5xx during status check. | Medium | Retried via circuit breaker; payment remains in current state. |
| `provider_status` | KREDI marks payment `succeeded`, but Payzone reports `pending` or `failed`. | **Critical** | Logged as mismatch; alerts finance team immediately. |
| `provider_amount` | Captured amount reported by Payzone differs from KREDI `amountMinor`. | **Critical** | Flagged as `amount_mismatch`; blocked from ledger posting. |
| `provider_currency` | Currency reported by Payzone is not `MAD`. | **Critical** | Flagged as `currency_mismatch`; blocked from ledger posting. |
| `ledger_missing` | Payment is marked `succeeded`, but no corresponding ledger transaction exists. | **High** | Queued for automatic recovery job (`recoverUnpostedPayments`). |
| `ledger_amount` | The ledger transaction amount does not equal the payment amount. | **Critical** | Exception recorded; requires manual finance audit. |
| `ledger_orphan` | A ledger transaction exists with source `payment_provider`, but no matching succeeded payment exists. | **Critical** | Flagged as unauthorized ledger entry; alerts compliance. |
| `settlement_missing` | A captured payment does not appear in Payzone's daily settlement report after T+3. | High | Logged in `reconciliation_exceptions` for provider query. |
| `fee_discrepancy` | Provider retained fee differs from KREDI's contractual fee schedule. | Medium | Computed variance flagged for commercial audit. |

---

## 3. Discrepancy Record Schema

All reconciliation findings are immutably persisted in `payment_reconciliation_findings` or `reconciliation_exceptions`:

```typescript
export interface PaymentDiscrepancyRecord {
  runId: string;                     // Unique run UUID
  exceptionId: string;               // RCX-... format
  paymentId: string | null;          // Internal KREDI payment UUID
  providerReference: string | null;  // Payzone reference (e.g. PZ_...)
  ledgerTransactionId: string | null;// Ledger row ID if posted
  kind: string;                      // Discrepancy classification
  expected: {
    amountMinor: number;
    currency: "MAD";
    status: string;
  };
  observed: {
    amountMinor: number | null;
    currency: string | null;
    status: string | null;
  };
  severity: "critical" | "high" | "medium" | "low";
  detectedAt: string;                // ISO timestamp
  status: "open" | "investigating" | "resolved";
  resolutionHistory: Array<{
    resolvedBy: string;
    action: string;
    timestamp: string;
  }>;
}
```

---

## 4. Automated Recovery of Unposted Payments

If a server process crashes or database connectivity drops between the provider capture confirmation and the internal ledger update, funds have been taken from the customer, but the customer's balance has not been credited.

### The Safe Recovery Algorithm (`recoverUnpostedPayments`):
1. Query payments where `status = 'succeeded'` AND `ledger_status = 'not_posted'` AND `updated_at < NOW() - 2 minutes`.
2. For each payment, execute direct server-to-server inquiry to Payzone (`provider.getPayment()`).
3. Verify that `truth.status === 'succeeded'`, `truth.amountMinor === payment.amountMinor`, and `truth.currency === 'MAD'`.
4. Call `postToLedger()` with `client_operation_id = payment.id`.
5. Because `ledger_transactions` enforces uniqueness on `(shop_id, client_operation_id)`, this recovery is **completely idempotent** and cannot create duplicate credits.
6. Record recovery audit log and increment `finance_payment_postings_recovered`.

---

## 5. Settlement Batch Balancing Equation

For every daily settlement report ingested from Payzone:

$$\text{Gross Captured} - \text{Total Provider Fees} + \text{Adjustments} = \text{Net Bank Payout}$$

If $\Delta \ne 0$, the settlement batch is marked `reconciliation_status = 'discrepancy'`, and a critical exception (`RCX-SETTLE-...`) is generated.
