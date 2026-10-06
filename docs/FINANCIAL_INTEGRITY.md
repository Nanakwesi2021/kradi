# Financial integrity (Phase 17 §6–§8, §11, §45–§47, §53–§55)

The rules every financial write in KREDI obeys, and where each one is enforced. A rule enforced only in application code is labelled so.

## Invariants

| # | Invariant | Enforced by | Layer |
|---|---|---|---|
| I1 | A ledger row is never updated or deleted | `kredi_reject_mutation`, `kredi_reject_truncate` triggers | DB |
| I2 | An account's cached balance = its last ledger `balance_after` | Deferred trigger `kredi_check_account_balance` (`KREDI_BALANCE_MISMATCH`) | DB |
| I3 | One ledger effect per operation | Unique (shop, client operation id) + payload comparison | DB + app |
| I4 | Every journal entry balances (Σ debits = Σ credits, ≥ 2 lines, amounts > 0) | Deferred constraint trigger `kredi_check_journal_balanced` (`KREDI_UNBALANCED_JOURNAL`) | DB |
| I5 | Journal entries and lines are never updated or deleted | Immutable triggers | DB |
| I6 | No posting into a closing or closed month | `journal_entries_period_open` (`KREDI_PERIOD_CLOSED`) | DB |
| I7 | One journal entry per source event | Unique `dedupe_key` | DB |
| I8 | Settlement batch `net = gross − fees + adjustments`; item `net = gross − fee`, signs by kind, fee ≥ 0 | CHECK constraints | DB |
| I9 | Settlement items are immutable; exception history is append-only; exceptions are never deleted | Triggers | DB |
| I10 | Fee schedules are immutable once created (only `effective_to` may be set, once) | `kredi_fee_schedule_guard` | DB |
| I11 | At most one live refund per payment; refunds are never deleted | Partial unique `payment_refunds_one_live_per_payment`; `payment_refunds_no_delete` | DB |
| I12 | Every refund that completed has exactly one ledger reversal | Reversal keyed by refund id; integrity check `refund_without_reversal` | DB + monitor |
| I13 | Amounts are integer minor units, MAD, within bounds | Integer columns, CHECKs, `assertMinor` (≤ 1e9) | DB + app |
| I14 | State changes follow the documented machines | `assertTransition` + conditional `UPDATE … WHERE status = from` | App (compare-and-set) |
| I15 | Same idempotency key + same payload → same result; different payload → refused | `idempotency_records` unique (scope, operation, key) + request hash | DB + app |
| I16 | A payment is `succeeded` only from a verified provider state | `applyProviderState` re-reads `getPayment`; webhooks never set state from their body | App |

## State machines (`src/server/finance/state.ts`)

| Object | Moves |
|---|---|
| Refund | `requested → approved \| cancelled`; `approved → processing \| cancelled`; `processing → completed \| failed` (or `processing` again: another provider check) |
| Settlement batch | `created → pending \| failed`; `pending → processing \| failed`; `processing → settled \| failed`; `settled → reversed`; `failed → pending` |
| Reconciliation run | `open → matched \| partially_matched \| exception`; `partially_matched → exception \| resolved`; `exception → resolved`; `matched \| resolved → closed` |
| Exception | `open \| investigating \| escalated → resolved \| waived` (final); `open \| investigating → escalated`; `open \| escalated → investigating` |
| Accounting period | `open → closing`; `closing → closed \| open` |
| Admin approval (four-eyes) | `pending → executing → executed \| failed` on approval (a different admin); `pending → rejected \| cancelled \| expired` |

Terminal states have no outgoing move. An illegal move returns `INVALID_STATE` (409). VERIFIED by `finance.test.ts` (unit) and `security.test.ts` (through the API).

## Idempotency

There are two mechanisms, and both are equivalent in contract:
- **Domain A** (credit ledger): the client operation id, unique per shop, compared with the payload (Phase 2). Offline devices rely on it.
- **Everything newer**: `idempotent(db, scope, payload, run)` over `idempotency_records`:
  - a replay returns the stored result;
  - a mismatch returns `IDEMPOTENCY_MISMATCH`;
  - a concurrent duplicate gets `CONFLICT` and retries;
  - a failed run may be retried with the same key;
  - records stuck `in_progress` for more than 15 minutes (crashed process) are released by the finance job.

Provider calls carry KREDI-chosen keys:
- `refund:<refund id>` for refunds;
- the payment id for payment creation.

A retry after a timeout therefore cannot create a second effect at the provider.

## Atomicity and crash recovery

Every multi-row financial change runs in one transaction. Where an external call sits between two local writes, a recovery job finishes the work with the same key:

| Gap | Recovery | Job |
|---|---|---|
| Provider confirmed payment, process died before ledger posting | `recoverUnpostedPayments` re-verifies and posts (key = payment id) | notifications |
| Refund sent, answer pending / timeout / crash | `processOpenRefunds` → `driveRefund` (same key) → `completeRefund` | notifications |
| Correction approved, crash before reversal | `recoverExecutingCorrections` (approval in `executing`) | finance |
| Settlement adjustment approved, crash before the journal entry | `recoverExecutingAdjustments` (entry keyed by adjustment id; a refused posting marks the approval `failed`) | finance |
| Idempotency record stuck `in_progress` | `releaseStaleIdempotency` | finance |

## Integrity monitor (Phase 16, extended)

`src/server/integrity/checks.ts` runs set-based checks on a schedule. It **records findings (`INT-…`) and never repairs**. Phase 17 adds:
- `journal_unbalanced`
- `settlement_batch_totals`
- `settlement_item_tenant` (item merchant ≠ payment's merchant)
- `duplicate_provider_reference`
- `refund_without_reversal`
- `refund_state_mismatch`
- `approval_stuck_executing`

There are 16 checks in total. After the 2,000-payment PostgreSQL run: 0 new findings in 102 ms (MEASURED).

## Corrections (§47)

Nothing is fixed in place.

| Wrong thing | Correction |
|---|---|
| Ledger row | Reversal row via the admin correction flow (four-eyes) |
| Journal entry | `reverseEntry` (sides swapped, at most once), then a new entry |
| Settlement difference | Manual `settlement_adjustment` (reason, evidence, four-eyes, journal entry) |
| Reconciliation exception | Resolve or waive with a written resolution. The underlying records are not touched |

## Evidence

| Claim | Label | Source |
|---|---|---|
| I1–I15 hold under unit, property and drill tests | VERIFIED | `tests/phase17/*.test.ts`: 36 passing |
| 300 random balanced entries keep the trial balance balanced globally and per account | VERIFIED | `finance.test.ts` (property) |
| 10,000 seeded fee cases: half-up, non-negative, monotonic | VERIFIED | `finance.test.ts` (property) |
| DB rejects a direct balance edit and any edit or delete of a ledger row | VERIFIED | `security.test.ts` |
| 100 duplicate webhooks → 1 ledger row; 20 concurrent refunds → 1 refund, 1 reversal (PostgreSQL) | MEASURED | `docs/perf/phase17-finance.json` |
| Migration 0016 changes no count or total in existing data | VERIFIED | `migration.test.ts` |
