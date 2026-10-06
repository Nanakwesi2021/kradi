# Financial source of truth (Phase 17 §2, §5, §9, §22)

KREDI has four financial domains. They never share a balance, a table or an identifier, and no report adds them together.

| Domain | What it records | Is it money movement? | Authoritative tables |
|---|---|---|---|
| **A: merchant–customer credit ledger** | What a customer owes a merchant | **No.** A record of debt, not funds | `ledger_transactions` (immutable, chained), `customer_accounts.balance_minor` (cached, DB-verified) |
| **B: KREDI platform billing** | What a merchant owes KREDI | Would be, once collected. **Collection not built** | `subscription_plans`, `merchant_subscriptions` |
| **C: external payment processing** | A payment attempt through a provider and its verified outcome | Yes, at the provider. KREDI records the provider's verified state | `payments`, `payment_attempts`, `payment_events`, `payment_webhooks`, `payment_refunds`, `provider_transactions` |
| **D: settlement and clearing** | What the provider paid out to merchants, its fees, and what it still owes | Yes, between provider and merchant. **KREDI holds no funds** | `settlement_batches`, `settlement_items`, `settlement_adjustments`, `journal_entries`/`journal_lines` (clearing journal), `fee_schedules` |

## Value → authoritative source

| Value | Authoritative source | Never derived from |
|---|---|---|
| Customer credit balance | Last `ledger_transactions.balance_after_minor` of the account = `customer_accounts.balance_minor` (enforced at commit) | UI numbers, device caches, reports, payments |
| Customer credit history | `ledger_transactions` (reversals are rows) | Audit logs or events (these are evidence, not truth) |
| Merchant receivable (all customers) | Σ `customer_accounts.balance_minor` for the merchant's shops | Payment volume |
| Merchant subscription status | `merchant_subscriptions.status` | Feature usage |
| Subscription invoice | **None exists** (NOT BUILT) | — |
| KREDI platform revenue | **None recorded** (no collection; the `platform_revenue` journal account exists, unused) | Payment volume, fees kept by providers |
| Payment provider state | The provider's answer to `getPayment` (verified), recorded in `payments.status` via the state machine; statement lines in `provider_transactions` | Webhook body alone, client redirect, "provider call returned OK" |
| Payment verified | `payments.status ∈ {succeeded, refunded}` (set only from a verified provider state) | `initiated`/`pending` |
| Ledger effect of a digital payment | One `ledger_transactions` row with `client_operation_id = payments.id`, `source = payment_provider` | The payment row itself |
| Refund | `payment_refunds` (state machine; `completed` only on provider confirmation) + one linked reversal row in the ledger (`operation id = refund id`) | Payment status alone |
| Fees | `settlement_items.fee_minor` (what the provider kept, as reported) and `expected_fee_minor` + `fee_schedule_id`/`version` (what the contract says) | Today's fee schedule applied to the past |
| Merchant settlement | `settlement_batches` / `settlement_items` imported from the provider's report | KREDI's own payment totals |
| Owed by provider to merchant | Clearing journal, `provider_receivable` account balance | Settlement totals alone |
| Reconciliation status | `financial_reconciliation_runs.status`, `settlement_batches.reconciliation_status`, `reconciliation_exceptions` | Absence of complaints |
| Ledger integrity | `integrity_findings` (Phase 16 monitor) + DB constraints | Reports |

## Identifiers (§10)

Each financial object has its own stable identifier. Provider ids are stored as references, never used as KREDI ids.

| Object | Identifier | Human reference |
|---|---|---|
| Ledger transaction | `ledger_transactions.id` | `K-…` (credit), `P-…` (payment), `C-…` (correction/reversal), `A-…` (adjustment) |
| Payment | `payments.id` | — |
| Payment attempt | `payment_attempts.id` (+ unique provider reference per provider) | — |
| Provider transaction | `provider_transactions.id` (+ unique `(provider, provider_txn_id)`) | provider's id |
| Refund | `payment_refunds.id` (+ unique idempotency key `refund:<id>`) | — |
| Settlement batch / item | `settlement_batches.id` / `settlement_items.id` | `STB-…`; provider settlement ref unique per provider |
| Reconciliation run | `financial_reconciliation_runs.id` | `RCN-…` |
| Reconciliation exception | `reconciliation_exceptions.id` | `RCX-…` |
| Journal entry | `journal_entries.id` (+ unique dedupe key per source) | `JE-…` |
| Integrity finding | `integrity_findings.id` | `INT-…` |
| Financial event | `domain_events.id` (versioned, correlation id) | — |

Prefixes never overlap across domains, so a reference tells which domain it belongs to.

## The distinctions the platform must not blur (§74)

| Pair | How the system tells them apart |
|---|---|
| **A customer owing a merchant** vs **money moving between institutions** | Domain A has no counterparty, provider or bank. Domain D rows always name a provider |
| **A payment attempt** vs **a verified payment** | `payment_attempts` and `payments.status = initiated/pending/processing` vs `succeeded`, which only `applyProviderState` sets after `getPayment` |
| **A ledger entry** vs **a settlement** | A ledger payment row exists when the payment is verified; a settlement item exists only when the provider reports paying it out (often a day or more later) |
| **KREDI revenue** vs **merchant funds** | Every clearing-journal account is merchant-owned except `platform_revenue` (unused). Provider fees are the merchant's expense, not KREDI's income |
| **Reconciliation** vs **correction** | Reconciliation never writes to A, C or D records. Only exceptions, matches and runs. Corrections are separate, authorised, audited actions |

## The four reconciliation tools

| Tool | Domain | Question it answers |
|---|---|---|
| Ledger reconciliation (`domain/reconciliation.ts`, Phase 3) | A | Does each account's cached balance equal its ledger chain? (one shop, deep) |
| Integrity monitor (`integrity/checks.ts`, Phase 16–17) | A, C, D | Do platform-wide invariants hold? (scheduled) |
| Payment reconciliation findings (`reconcilePayments`, Phase 5) | C | Does the provider, asked payment by payment, agree with KREDI? (diagnostic) |
| Statement reconciliation engine (`finance/reconciliation.ts`, Phase 17) | C, D | Does the provider's statement and settlement agree with KREDI, including what KREDI does not know about? (daily) |
