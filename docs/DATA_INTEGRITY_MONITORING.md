# Data integrity monitoring (Phase 16 §65–§67)

Integrity rests on **prevention** in the database. The automated monitor in `src/server/integrity/checks.ts` is a second line that would catch a defect the first line missed, or a change made behind the application's back (a manual SQL session, a restore, a bad migration).

## Layer 1: prevention (enforced on every write)

| Invariant | Enforced by |
|---|---|
| A ledger row is never updated, deleted or truncated | Triggers `ledger_transactions_immutable` and `*_no_truncate` (0001, 0003) |
| One effect per operation | Unique `(shop_id, client_operation_id)` |
| Per-account sequence without duplicates | Unique `(account_id, account_seq)` + chain guard triggers (0003) |
| A transaction is reversed at most once | Unique `reverses_transaction_id` |
| A ledger row belongs to its account's shop | Composite FK `(account_id, shop_id)` → `customer_accounts`. Tested in Phase 16: moving a row to another tenant is refused **even with triggers disabled** |
| Balance never negative; amounts positive; MAD only | Check constraints (0004, ledger checks) |
| One ledger posting per digital payment | Unique `payments.ledger_transaction_id` |
| Serialised money per account | Row lock on `customer_accounts` inside the money transaction. **Measured on PostgreSQL 16:** 200 racing credits, payments and duplicates on one account gave an exact balance and an unbroken chain |

## Layer 2: automated detection

| Check | Severity | What it detects | Scope |
|---|---|---|---|
| `balance_mismatch` | critical | Cached balance ≠ sum of posted ledger effects | Incremental (accounts active since the last run) / full |
| `ledger_chain_break` | critical | Sequence gap, or `balance_after` ≠ previous + effect | Incremental / full |
| `ledger_tenant_mismatch` | critical | Ledger row shop ≠ account shop | Incremental / full |
| `payment_ledger_mismatch` | critical | Digital payment linked to a ledger row with a different amount, type, account or shop | All payments with a posting |
| `payment_not_posted` | high | Provider succeeded but no ledger posting after 1 h | All |
| `sync_applied_missing_tx` | high | Sync operation reported as applied whose transaction does not exist (last 7 days) | 7 days |
| `shop_region_scope` | high | Shop in a region of another organization | All |
| `future_dated_transaction` | medium | Ledger row dated > 1 day in the future | Incremental / full |
| `invalid_customer_phone` | low | Customer phone not E.164 Moroccan mobile | All |

Duplicate transactions and negative balances are not polled because the database cannot hold them (constraints above).

Data-quality signals that already exist elsewhere and are **not** duplicated here: reconciliation runs (`domain/reconciliation.ts`), payment reconciliation findings, `reporting/data-quality.ts` (missing localisation, invalid amounts in analytics), and Phase 12 anomalies.

## How a violation is handled

1. **Recorded.** An `integrity_findings` row with reference `INT-XXXXXXXX`. There is one open finding per (check, entity), and re-detection only updates `last_seen_at`.
2. **Alerted.** One `integrity.violation` error log line per *new* finding (`check`, `severity`, `reference`, `shopId`, `entityId`). This is the alert hook (ALERTING_POLICY.md). Health service `integrity` turns CRITICAL while any critical finding is open.
3. **Investigated.** An operator uses the reference with `/api/admin/integrity` (list), `/api/admin/transactions/:ref` and the per-account deep reconciliation (`/api/admin/reconcile`). The finding is moved to `acknowledged`, then `resolved` with a mandatory written resolution (audited).
4. **Never repaired by the platform.** Corrections go through the existing two-person correction flow (admin corrections → approval → *new* ledger rows), never by editing data. Tested: after detection, ledger rows and balances are byte-for-byte unchanged.

## Schedule and cost

| Run | When | Measured cost |
|---|---|---|
| Incremental | Every 15 min (`integrity` job), accounts active since the previous successful run (10 min overlap, max 24 h) | See report "integrity_incremental_15min" |
| Full | Nightly (`/api/admin/integrity` POST or job with `?full=1`) | See report "integrity_full_run" (100,000 accounts / 2,000,000 rows on PostgreSQL 16) |

Each check runs in its own read-only transaction with `statement_timeout` = 300 s, so it cannot run unbounded or hold locks: the checks take no row locks.

## Tests

`tests/phase16/reliability.test.ts › data integrity monitoring`:
- a clean ledger produces no findings;
- injected balance drift and a chain break are detected, with references, de-duplicated across runs, and repair nothing;
- cross-tenant corruption cannot be written at all;
- the incremental scope is respected.

On PostgreSQL: zero findings after every load/stress profile (`tests/phase16/pg.load.test.ts`), and after a backup restore (`scripts/dr-drill.sh`).
