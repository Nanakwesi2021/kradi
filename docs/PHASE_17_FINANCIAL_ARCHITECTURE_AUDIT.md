# Phase 17: financial architecture audit

Audited 2026-10-06 against the repository at v0.16.0 (commit `e61aa6f`), **before** any Phase 17 change. Each finding states what was found, where, its severity, and what Phase 17 did about it. Evidence is code, schema or a test; "VERIFIED" means a passing test proves it.

## 1. What exists, by domain

| Domain | Tables | Services | Notes |
|---|---|---|---|
| **A: credit ledger** (customer owes merchant) | `ledger_transactions`, `customer_accounts` (cached `balance_minor`), `cash_sales` (no balance effect) | `domain/ledger.ts` (credit, payment, reversal), `admin/transactions.ts` (two-person corrections), `domain/sync.ts` (offline) | Strongest part of the system: DB-enforced immutability, chain and balance triggers |
| **B: platform billing** (merchant owes KREDI) | `subscription_plans`, `merchant_subscriptions` | `admin/billing.ts`, `org/entitlements.ts` | **No invoices, no collection, no billing payments, no revenue record** |
| **C: provider processing** | `payments`, `payment_attempts`, `payment_events`, `payment_webhooks`, `payment_refunds`, `payment_reconciliation_findings`, `sandbox_provider_payments` | `domain/payments.ts`, `integrations/payments/*` | Only a sandbox adapter. Production: NOT CONFIGURED |
| **D: settlement / treasury** | none | none | Did not exist |

No domain shared a table or a balance with another. Verified by reading every `balance`, `amount` and `_minor` column in `schema.ts`. The only stored balance is `customer_accounts.balance_minor` (Domain A).

## 2. Findings

| # | Finding | Where | Severity | Phase 17 action |
|---|---|---|---|---|
| F1 | **Failed refunds were DELETED** to allow a retry, which erased financial history | `payments.ts` `refundPayment`: `db.delete(paymentRefunds)` | **P1** | Fixed. Refund state machine, failed rows kept, partial unique index (one *live* refund per payment), `payment_refunds_no_delete` trigger. VERIFIED (drill: "refund refused … KEPT") |
| F2 | **A refund the provider answered "pending" was never completed** (nothing polled it) | `payments.ts` | **P1** | Fixed. `driveRefund` + `processOpenRefunds` (notifications job) re-ask the provider with the same idempotency key. VERIFIED |
| F3 | Refund was not crash-safe: the provider could refund and the process die before the ledger reversal; no recovery | `payments.ts` | **P1** | Fixed. Same as F2: approved/processing refunds are driven again; the reversal is keyed by the refund id (one, ever). VERIFIED (concurrent and pending tests) |
| F4 | A verified payment whose process died between "succeeded" and the ledger posting stayed unposted forever. Detected by the Phase 16 integrity check after 1 h, never recovered | `payments.ts` `applyProviderState` → `postToLedger` | **P1** | Fixed. `recoverUnpostedPayments` re-verifies with the provider and posts with the payment id as key. VERIFIED ("process died … recovery posts exactly once") |
| F5 | Admin correction marked the approval `executed` **before** posting the reversal; a crash in between left an "executed" correction with no reversal | `admin/transactions.ts` `approveCorrection` | **P1** | Fixed. New `executing` state; `executed` only after the reversal exists; `recoverExecutingCorrections` re-runs with the same key; integrity check `approval_stuck_executing`. VERIFIED |
| F6 | Sandbox refund was not idempotent by key (a retry could fail or differ) | `integrations/payments/sandbox.ts` | P2 | Fixed. Same key returns the same refund, as real providers do |
| F7 | `idempotency_keys` table defined but **never used** (dead) | `schema.ts` | P3 | New central `idempotency_records` used by every new financial mutation. Old table left in place (contract release) |
| F8 | No statement-level reconciliation: Phase 5 `reconcilePayments` re-reads each payment from the provider (N calls, latest 500 only) and cannot see what the provider has that KREDI does not | `payments.ts` | P2 | Added deterministic statement reconciliation (`finance/reconciliation.ts`). The Phase 5 tool is kept as a per-payment diagnostic |
| F9 | No settlement, fee, or clearing records: there was no way to know whether a provider paid a merchant, or what it kept | none | P2 (no provider yet) | Added settlement batches/items, versioned fees, double-entry clearing journal. All flag-gated, sandbox only |
| F10 | Platform billing has no invoices, billing payments or revenue records | `admin/billing.ts` | P1 for charging merchants; not for the record platform | **Not built** in Phase 17 (needs a billing provider and legal/tax review). Documented as NOT BUILT |
| F11 | Three reconciliation concepts with similar names: ledger reconciliation (Domain A), payment reconciliation findings (Phase 5), integrity monitor (Phase 16) | various | P3 (clarity) | Roles documented in FINANCIAL_SOURCE_OF_TRUTH.md; the Phase 17 engine is the fourth, for provider statements |
| F12 | `payments.ledger_status` was free text | schema | P3 | CHECK constraint (`not_posted|posted|needs_review`) |
| F13 | Health page (Phase 16) showed "…" for four new services and `[object Object]` for nested signals | `app/admin/health/page.tsx` | P3 (Phase 16 regression) | Fixed (translations + rendering) |

## 3. Checks that found nothing wrong

| Question | Answer | Evidence |
|---|---|---|
| Hidden balance mutations? | **None.** Only `domain/ledger.ts` writes `customer_accounts.balance_minor`; the DB refuses any write that disagrees with the latest ledger row (deferred trigger `kredi_check_account_balance`) | Static scan + DB test (`phase17/security` › "no financial god mode"). VERIFIED |
| Direct ledger edits possible? | No: UPDATE, DELETE and TRUNCATE are refused by triggers | VERIFIED |
| Generic "update balance" endpoint? | None among the 181 API routes | Static scan. VERIFIED |
| Duplicate financial models? | No overlapping money tables. Cash sales are deliberately separate from customer debt | Schema review |
| Conflicting balance calculations? | One authoritative balance per account (ledger chain = cached balance, enforced). Reports differ in **definitions** (gross vs net of reversals), which are now stated per section in the financial report | `finance/reports.ts` |
| Ledger idempotency? | Unique (shop, operation id) + payload comparison; a mismatch is refused | Phase 3/6 tests; Phase 16 PostgreSQL storm (300 → 1) |
| Transaction boundaries (ledger)? | Every credit/payment/reversal is one DB transaction: row, balance, audit, outbox event | `ledger.ts` `postLocked` |
| Payment state machine? | Explicit, conditional updates, illegal moves ignored | Phase 5 tests |
| Provider trust? | Webhooks are hints: signature + freshness checked, then the provider is asked again (`getPayment`) | Phase 5 tests; Phase 17 forged/stale tests |
| Floating point in money? | No. Amounts are integers; `bigint` columns read as JS numbers well below 2⁵³ (max 10,000,000 MAD); fee maths uses BigInt | `finance/money.ts`, property test (10,000 cases) |
| AI with financial authority? | None. The tool catalogue is read-only plus `propose_payment` (the merchant confirms through the normal endpoint) | VERIFIED (`phase17/security`) |
| Cross-tenant financial access? | Refused (404) for refunds and money operations; the composite FK makes a cross-tenant ledger row impossible | VERIFIED (Phase 16 PostgreSQL, Phase 17) |
| Offline authority? | Each queued operation is authorized **at sync time** with the current role, shop status, device status and session. A revoked device or suspended shop is refused. No maximum offline duration | Phase 6/13 tests. Phase 17 adds the `offline_backdated` anomaly signal; no hard cap (by decision: see FINANCIAL_RISK_ENGINE.md) |

## 4. Race conditions examined

| Race | Result |
|---|---|
| Two webhooks for one event | One row per provider event id. VERIFIED: 100 identical webhooks on PostgreSQL → 1 ledger row (see report) |
| Concurrent refunds of one payment | Before: second request failed with an error. After: one live refund (partial unique index); repeats return it. VERIFIED: 20 concurrent on PostgreSQL → 1 refund, 1 reversal, provider refunded once |
| Concurrent approvals of one correction or adjustment | Compare-and-set on `pending`; the second gets CONFLICT. VERIFIED (Phase 7, Phase 17) |
| Concurrent idempotent admin actions | `idempotency_records` unique key; one runs, others get CONFLICT then the stored result. VERIFIED (30 concurrent → 1 run) |
| Payment confirmed while the ledger refuses it (e.g. balance already paid in cash) | Never forced: `needs_review` + a review entry. Unchanged since Phase 5 |
