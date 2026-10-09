# FINANCIAL SOURCE-OF-TRUTH AUDIT

**Platform:** Antigravity / PostgreSQL 16  
**Date:** 2026-10-09  
**Status:** COMPLETE & VERIFIED  
**Scope:** Domains A, B, C, D, and E Isolation & Monetary Integrity

---

## 1. Executive Summary

In KREDI, financial integrity depends on a fundamental architectural principle: **The five financial domains are structurally decoupled and strictly isolated.**

No two financial domains share mutable balance columns, interchange accounting records, or execute direct cross-domain mutations. Domain boundaries are enforced at three layers:
1. **Database Schema & Constraints:** Separate tables, separate enum lifecycles, and composite foreign keys.
2. **Database Engine Triggers:** Deferred constraint triggers validate balance derivations; append-only triggers reject mutations.
3. **Domain Service API Layer:** All writes must route through validated domain services (`postCredit`, `recordPayment`, `reverseTransaction`, `initiatePayment`, `importSettlements`, `postEntry`). Direct SQL writes that bypass these services fail database constraint triggers.

---

## 2. Five Financial Domains Architecture

```
┌──────────────────────────────────────────────────────────────────────────────────┐
│                             KREDI FINANCIAL DOMAINS                              │
├──────────────────────────────────────────────────────────────────────────────────┤
│                                                                                  │
│   [DOMAIN A] Merchant-Customer Credit Ledger                                     │
│   • Authoritative Table: ledger_transactions (Cached: customer_accounts)         │
│   • Tracks: Informal carnets, micro-credit extensions, repayments, reversals     │
│   • Invariant: Σ effect_minor = customer_accounts.balance_minor                  │
│                                                                                  │
│   [DOMAIN B] KREDI Platform Billing & Subscriptions                              │
│   • Authoritative Tables: merchant_subscriptions, fee_schedules                  │
│   • Tracks: Monthly SaaS fees, platform tier entitlements, platform revenue      │
│   • Invariant: Completely isolated from merchant credit carnets                  │
│                                                                                  │
│   [DOMAIN C] External Payment Processing & Gateway Integration                   │
│   • Authoritative Tables: payments, payment_attempts, payment_webhooks           │
│   • Tracks: Gateway intents, CMI/wallet attempts, provider webhooks, refunds     │
│   • Invariant: Webhook + provider confirmation required before posting           │
│                                                                                  │
│   [DOMAIN D] Commerce & Inventory Transactions                                   │
│   • Authoritative Tables: pos_sales, pos_sale_items, cash_sales                  │
│   • Tracks: Over-the-counter sales, cash register receipts, itemized tickets     │
│   • Invariant: Cash sales do not create customer debt or credit ledger rows      │
│                                                                                  │
│   [DOMAIN E] Settlement, Clearing & Treasury Journal                             │
│   • Authoritative Tables: journal_entries, journal_lines, settlement_batches     │
│   • Tracks: Double-entry clearing, payout obligations, provider reconciliations  │
│   • Invariant: Σ Debits = Σ Credits per entry; zero single-sided postings        │
│                                                                                  │
└──────────────────────────────────────────────────────────────────────────────────┘
```

---

## 3. Financial Source-of-Truth Matrix

| Monetary Concept | Authoritative Table / Model | Authoritative State Field | Authoritative Amount Field | Derived / Cached Representation | Validation Mechanism |
|---|---|---|---|---|---|
| **Customer Outstanding Debt** | `ledger_transactions` | `status = 'posted'` | `SUM(effect_minor)` | `customer_accounts.balance_minor` | Constraint trigger `customer_accounts_balance_matches_ledger` |
| **Credit Transaction Effect** | `ledger_transactions` | `type = 'credit'` | `amount_minor` (cents) | `balance_after_minor` | Trigger `kredi_ledger_before_insert()` |
| **Cash Repayment** | `ledger_transactions` | `type = 'payment'` | `-amount_minor` | `balance_after_minor` | Trigger `kredi_ledger_before_insert()` |
| **Transaction Reversal** | `ledger_transactions` | `type = 'reversal'` | `-orig.effect_minor` | `reverses_transaction_id` | Foreign key `ledger_reverses_same_account_fk` |
| **Digital Payment Intent** | `payments` | `status` (enum) | `amount_minor` | Client modal display | Gateway signature + webhook verification |
| **Gateway Payout Settlement** | `settlement_batches` | `status` | `net_minor`, `fee_minor` | Provider statement comparison | Double-entry journal `postPaymentJournal` |
| **Platform Subscription Fee**| `subscription_plans` | `status = 'active'` | `price_monthly_minor` | Invoice lines | Billing service runbook |
| **POS Commerce Sale** | `pos_sales` | `status = 'completed'` | `total_minor` | Register daily drawer summary | Direct inventory deduction |
| **Marketplace Order Total** | `marketplace_orders` | `status` | `total_amount_minor` | Escrow / settlement tracking | Marketplace commission engine |
| **Accounting Clearing** | `journal_lines` | Entry `posted_at` | `amount_minor` (`side`) | Trial balance report | Constraint trigger `journal_lines_balanced` |

---

## 4. Analysis of Financial Integrity Guarantees

### 4.1 Single Authoritative Definition of Balances
- **Myth:** `customer_accounts.balance_minor` is the source of truth for debt.
- **Reality:** `customer_accounts.balance_minor` is strictly an indexed **read cache** for fast lookups. The single source of truth is the append-only stream of rows in `ledger_transactions`.
- **Enforcement:** If any process attempts to update `balance_minor` without a corresponding sequence of rows in `ledger_transactions`, the PostgreSQL constraint trigger `customer_accounts_balance_matches_ledger` immediately throws `KREDI_BALANCE_MISMATCH` and aborts the transaction.

### 4.2 Exact Monetary Arithmetic (MAD Minor Units)
- **Currency:** Explicit `'MAD'` (Moroccan Dirham).
- **Representation:** Integer minor units (`1 MAD = 100 centimes`). Stored as `bigint` in PostgreSQL and mapped to JavaScript integer numbers.
- **Bounds Checking:** Values must satisfy:
  $$0 < \text{amountMinor} \le \text{MAX\_SAFE\_INTEGER} = 9{,}007{,}199{,}254{,}740{,}991$$
- **Rounding:** Fee calculations and basis-point conversions use strict **half-up rounding** (`applyBps`), preventing fractional drift.
- **Floating-Point Prohibition:** Floating-point numbers, scientific notation, strings, and negative amounts are rejected at input boundaries.

### 4.3 Immutability of Posted Transactions
- Posted rows in `ledger_transactions` and `journal_entries` are immutable.
- Direct database mutations are blocked by trigger `kredi_reject_mutation()`:
  ```sql
  CREATE TRIGGER ledger_transactions_immutable
    BEFORE UPDATE OR DELETE ON ledger_transactions
    FOR EACH ROW EXECUTE FUNCTION kredi_reject_mutation();
  ```
- Errors are corrected exclusively through explicit, authorized **reversal transactions** (`type = 'reversal'`) that reference the original transaction ID.

### 4.4 Prevention of Competing Financial Authority
- **No Shared Balance Fields:** Domain B (platform subscriptions) and Domain D (POS sales) have zero columns in Domain A tables (`customer_accounts` or `ledger_transactions`).
- **No Direct Table Writes:** No API handler or worker writes raw SQL to `ledger_transactions` or `customer_accounts` without invoking the domain service `postLocked`.
- **Double-Entry Clearing (Domain E):** All movements between merchants, platforms, and payment providers are recorded in double-entry pairs (`Σ debits = Σ credits`).

---

## 5. Potential Integrity Risks & Mitigations

| Identified Risk | Severity | Built-in Mitigation | Verification Status |
|---|---|---|---|
| **Stale cache read during concurrent writes** | High | Row-level locking: `FOR UPDATE` on `customer_accounts` serializes transactions per customer. | Verified in `pg.load.test.ts` (200 parallel ops) |
| **Offline sync overwriting server balance** | Critical | Server ledger alone decides balance; client submit is an operation request, not a balance write. | Verified in `sync.test.ts` & `integrity-validation.test.ts` |
| **Duplicate webhook posting duplicate credit** | High | Unique index on `payment_webhooks(provider, event_id)` and `payments(idempotency_key)`. | Verified in `pg.finance.test.ts` (100x webhook storm) |
| **Negative customer debt balance** | Medium | Check constraint `accounts_balance_nonneg` (`balance_minor >= 0`). | Verified in `ledger-engine.test.ts` |
| **Unbalanced double-entry journal** | Critical | Constraint trigger `journal_lines_balanced` asserts debit sum = credit sum at commit. | Verified in `finance.test.ts` |

---

## 6. Audit Verdict

KREDI maintains complete separation of its five financial domains. No duplicated financial authority or competing balance definitions exist. All transactions follow strict single-source-of-truth invariants.

**Verdict: FINANCIAL SOURCE-OF-TRUTH PASS**
