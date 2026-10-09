# KREDI MOROCCO — PHASE 27: FINANCIAL INTEGRITY MONITORING & INVARIANT CONTROLS

**Target Market:** Morocco  
**Execution Platform:** Antigravity  
**Priority:** Critical (P0 / Mission Invariant)  
**Document Identifier:** `PHASE_27_FINANCIAL_INTEGRITY_MONITORING.md`  

---

## 1. Prime Directive: Immutability of Financial Records

In KREDI Morocco, **financial correctness supersedes application availability**. A ledger failure must halt processing rather than post ambiguous transactions.

> [!CAUTION]
> **Cardinal Invariant:** Never automatically modify, overwrite, or delete financial records to clear a monitoring alert. Never permit AI agents, automated healing scripts, or administrative bypasses to alter posted ledger transactions. Discrepancies must be investigated by human finance operators and resolved strictly through forward-dated corrective journal entries or formal refund reversals.

---

## 2. Automated Financial Integrity Audit Suite (16 Set-Based Checks)

KREDI executes 16 automated, platform-wide SQL integrity checks (`src/server/integrity/checks.ts`) scheduled every 15 minutes. Every violation generates an immutable `integrity_findings` record (with reference `INT-...`), emits a high-priority `integrity.violation` error log, and surfaces on the operator health console.

| Check Identifier | Severity | Detection Rule (SQL Invariant) | Potential Root Cause | Recommended Investigation & Remediation | Escalation Owner |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`balance_mismatch`** | **Critical (P1)** | `customer_accounts.balance_minor <> SUM(ledger_transactions.effect_minor)` | Concurrency anomaly or uncommitted transaction side-effect | Query `account_id`; verify sum of all posted ledger transactions; issue corrective adjustment entry. | Financial Systems Lead |
| **`ledger_chain_break`** | **Critical (P1)** | Sequence gaps in `account_seq` (1..n) OR `balance_after <> prev_balance + effect` | Race condition during concurrent account balance update | Inspect row locks on `customer_accounts`; audit sequential history; re-chain balances via ledger adjustment. | Principal Database Architect |
| **`ledger_tenant_mismatch`** | **Critical (P1)** | `ledger_transactions.shop_id <> customer_accounts.shop_id` | Cross-tenant data leak or corrupted transaction context | **Immediate account freeze.** Audit session tokens and request context; isolate affected merchant shop. | Security & Compliance Lead |
| **`journal_unbalanced`** | **Critical (P1)** | `SUM(debit_lines) <> SUM(credit_lines)` OR `count(lines) < 2` per journal entry | Double-entry constraint violation during fee or settlement clearing | Inspect failed journal entry ID in `journal_entries`; verify balancing lines; post balancing clearing adjustment. | Finance Operations Lead |
| **`settlement_batch_totals`**| **Critical (P1)** | `batch.gross_minor <> SUM(items.gross) OR batch.fees_minor <> SUM(items.fees)` | Aggregation error or truncated settlement import file | Compare bank clearing file against `settlement_items`; halt payout release until batch sums match. | Finance Operations Lead |
| **`settlement_item_tenant`** | **Critical (P1)** | Settlement item shop differs from payment shop | Misattributed card acquiring settlement | Inspect settlement parser; ensure tenant shop ID propagates from initial payment token. | Payments Lead |
| **`duplicate_provider_reference`**| **Critical (P1)** | $> 1$ payment records claiming the same `provider_reference` | Gateway webhook duplicate or replay attack | Identify all payment IDs sharing the external reference; mark duplicate as `needs_review`; verify single ledger debit. | Payments Lead |
| **`payment_ledger_mismatch`** | **Critical (P1)** | Payment amount, currency, or account differs from linked ledger row | Parameter tampering or race condition during posting | Inspect `payments` vs `ledger_transactions`; lock payment; verify transaction amount in gateway portal. | Payments Lead |
| **`payment_not_posted`** | **High (P2)** | Payment `status = 'succeeded'` but `ledger_status <> 'posted'` after 1 hour | Worker crash between gateway confirmation and ledger post | Execute payment recovery job (`finance_payment_postings_recovered`); post ledger row under idempotency key. | Core Backend Lead |
| **`refund_without_reversal`** | **High (P2)** | Refund completed at gateway, but no reversal posted in ledger | Disconnected refund execution; network timeout | Inspect `payment_refunds`; post linked ledger reversal transaction to restore customer balance. | Payments Lead |
| **`refund_state_mismatch`** | **High (P2)** | Payment marked `refunded` without completed refund record (or vice versa) | Inconsistent state machine transition | Check audit log for refund initiator; sync terminal status with gateway transaction record. | Payments Lead |
| **`sync_applied_missing_tx`** | **High (P2)** | Offline sync reported `status = 'applied'` but transaction ID missing in ledger | Dropped offline sync transaction write | Re-ingest raw sync operation payload from `sync_operations`; post missing ledger transaction. | Mobile / Offline Lead |
| **`approval_stuck_executing`**| **High (P2)** | Admin financial correction stuck in `executing` status $> 1\text{ hour}$ | Worker terminated mid-execution of four-eyes approval | Inspect admin approval record; resume execution or mark failed for re-approval. | Operations Lead |
| **`shop_region_scope`** | **High (P2)** | Shop placed in region belonging to another merchant/org | Cross-organization administrative error | Inspect organization management audit trail; re-assign shop to correct merchant region. | Compliance Lead |
| **`future_dated_transaction`**| **Medium (P3)** | Transaction `occurred_at` dated $> 1\text{ day}$ in the future | Client device clock skew or fraudulent timestamp | Inspect device clock drift; enforce server timestamp for ledger posting time. | Core Backend Lead |
| **`invalid_customer_phone`** | **Low (P4)** | Phone number does not match Moroccan mobile regex `+212[67]\d{8}` | Legacy or malformed customer import record | Queue customer record for operator review and phone re-verification. | Support Lead |

---

## 3. Financial Reconciliation Exceptions Lifecycle (`RCX-...`)

When daily automated reconciliation between internal ledger transactions and gateway settlement files detects discrepancies:

1. **Exception Opening:** The engine executes `openException()` (`src/server/finance/exceptions.ts`), creating an immutable row in `reconciliation_exceptions`.
2. **Deterministic Deduplication:** Deduplicated via key `${type}:${provider}:${internalRef}:${externalRef}` so that identical discrepancies are not duplicated.
3. **Audit Trail:** Every status change generates an append-only row in `reconciliation_exception_events`.
4. **Four-Eyes Approval:** Any exception waiver or write-off exceeding the threshold (e.g. $> 500\text{ MAD}$) requires explicit secondary authorization from a separate Senior Finance Admin before execution.
5. **Database Immutability Trigger:** PostgreSQL table triggers strictly reject `DELETE` queries on `reconciliation_exceptions`.

---

## 4. Operational Invariant Rules for Operators

- **Rule 1 (No Manual DB Edits):** Directly executing `UPDATE customer_accounts SET balance_minor = ...` or `DELETE FROM ledger_transactions` via SQL bastion is **strictly prohibited** and constitutes a critical security breach.
- **Rule 2 (Double-Entry Balancing):** Every correction must be enacted via `postCorrection()` in `src/server/admin/transactions.ts`, which posts an offsetting ledger transaction with full admin audit metadata and reference.
- **Rule 3 (Reconciliation Before Payout):** No merchant settlement payout is released until the day's settlement batch totals match the provider file with zero open critical exceptions.
