# Reconciliation engine (Phase 17 §14–§16, §49)

Code: `src/server/finance/reconciliation.ts`, `exceptions.ts`, `settlement.ts`. Status: **ARCHITECTURALLY_READY_NOT_ACTIVATED**. It runs against the sandbox provider only, behind the `finance_infrastructure` flag (off by default).

## Inputs

| Side | Source | Window |
|---|---|---|
| KREDI | `payments` with status `succeeded`/`refunded` by `succeeded_at`; `payment_refunds` with status `completed` by `completed_at` | `[window_start, window_end)` |
| Provider | `provider_transactions`, imported from `adapter.listTransactions` (immutable statement lines) | the window ± 3 days look-back/ahead, so a capture recorded the day before confirmation still matches |
| Provider settlement | `adapter.listSettlements` → `settlement_batches` / `settlement_items` | by settlement date |

## Matching (deterministic, in order)

1. **Provider reference.** `payments.provider_reference` = statement `provider_reference`, or `payment_attempts.provider_reference` for a payment KREDI does not consider paid. Refunds: `payment_refunds.provider_reference` = statement `provider_txn_id`.
2. **Field comparison** on the matched pair: currency, then amount, then status, then ledger posting.
3. Nothing is matched on amount or date alone. **AI is not part of matching.** It may summarise exceptions for a person (Phase 12 boundary).

## Outcomes

| Situation | Result | Exception type | Severity |
|---|---|---|---|
| Reference, currency, amount, status agree; ledger posted | `matched` | — | — |
| KREDI payment confirmed < 1 h ago, not yet on the statement | `unmatched` (run `partially_matched`) | — (decided by the next run) | — |
| KREDI verified payment, no provider capture | mismatch | `missing_at_provider` | critical |
| Statement capture with no KREDI payment or attempt | mismatch | `missing_in_kredi` | high |
| Capture for a payment KREDI holds as failed/cancelled/expired | mismatch | `status_mismatch` | critical |
| Amounts differ | mismatch | `amount_mismatch` | critical |
| Currencies differ | mismatch | `currency_mismatch` | critical |
| Two captures for one reference, or one statement id with different content | — | `duplicate_provider_txn` | critical |
| Verified payment not posted to the ledger (and not under review) | mismatch | `ledger_missing` | high |
| Provider refund KREDI did not make | mismatch | `unexpected_refund` | critical |
| Chargeback / provider adjustment line | mismatch | `unexpected_reversal` | critical |
| KREDI refund missing at the provider / different amount | mismatch | `missing_at_provider` / `refund_mismatch` | high / critical |
| Settlement report internally inconsistent (Σ items ≠ totals, or gross − fees + adjustments ≠ net, or non-MAD) | report **not imported** | `settlement_total_mismatch` | critical |
| Settlement fee ≠ versioned schedule (beyond `finance_fee_tolerance_minor`) or no schedule | batch imported, `exception` | `fee_mismatch` | medium |
| Settlement item for an unknown payment | batch imported, `exception` | `missing_in_kredi` | high |
| Verified payment not settled within `finance_settlement_expected_days` (3) | — | `delayed_settlement` | medium |

## Exceptions

- **Reference** `RCX-…`. Fields: type, severity, provider, internal and external references, payment, batch, shop, amount, expected, difference, status, assignee, resolution, resolver, approval, timestamps.
- **De-duplication:** one open exception per (type, provider, internal reference, external reference). Re-running a window adds nothing.
- **Lifecycle:**
  ```text
  open → investigating → resolved | waived | escalated → …
  ```
  Resolved and waived are final.
  - Resolving or waiving needs a written resolution (≥ 10 characters).
  - Waiving an absolute difference above `finance_waiver_approval_threshold_minor` (default 1,000 MAD) creates a four-eyes approval instead: another finance admin decides, never the requester.
- **Audit:** every move is an append-only `reconciliation_exception_events` row, plus an `audit_logs` entry. A DELETE on exceptions is refused by a trigger.
- **Alert hook:** one `finance.reconciliation_exception` error log line per new exception.
- **Run lifecycle:**
  ```text
  open → matched | partially_matched | exception → resolved → closed
  ```
  A run becomes `resolved` when its last exception is resolved or waived. It can be closed only then (or when matched).

## Jobs (§49)

The `finance` job runs every 15 minutes:
- **Always:** correction recovery, release of stale idempotency records.
- **Behind the flag:**
  - payment journal;
  - settlement import (the last 3 days);
  - yesterday's payment reconciliation, once per provider and window (idempotent: an existing run for the window is skipped);
  - delayed-settlement detection.

Every run is recorded in `job_runs` and never overlaps itself (Phase 16).

## Evidence

| Test (VERIFIED) | File |
|---|---|
| Full drill matched with 0 exceptions, difference 0 | `tests/phase17/drill.test.ts` |
| Amount mismatch, unknown capture, unexpected refund, status mismatch, missing at provider: all detected, KREDI payments byte-identical before and after, no duplicates on re-run | same |
| Duplicate statement line, fee mismatch, inconsistent report, delayed settlement | same |
| Exception lifecycle, four-eyes waiver, no deletion, run close | same |
| Provider outage during a run leaves no partial run | same |
| PostgreSQL, 2,000 payments: see the Phase 17 report | `tests/phase17/pg.finance.test.ts` |
