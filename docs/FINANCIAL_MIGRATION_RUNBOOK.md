# Financial migration runbook (Phase 17 §57–§58)

Use this for any migration that touches a financial table. It covers the ledger, payments, refunds, approvals, the journal and settlement. Migration 0016 is the worked example.

## Rules

1. **Expand / contract** (DATABASE_RUNBOOK.md):
   - add first;
   - switch code;
   - remove in a later release, after review.
2. **No migration rewrites financial history.**
   - Allowed: renaming a status value in place (0016 did this for refunds).
   - Allowed: backfilling a new nullable column.
   - Not allowed: changing an amount, a balance, a ledger row or a journal row. The triggers make most of these impossible; the review must catch the rest.
3. **Fingerprint before and after.**
   - Measure row counts and sums of every money column for: ledger, accounts, payments, refunds, attempts, webhooks, settlement and journal.
   - The fingerprints must be identical, except for documented renames.
4. **Apply with the reviewed runner, never at boot:**
   ```bash
   DATABASE_URL=… node scripts/migrate.ts            # plan
   DATABASE_URL=… node scripts/migrate.ts --apply    # one transaction, advisory lock
   ```
   - The runner refuses out-of-order migrations.
   - It also refuses DROP TABLE/COLUMN/TYPE, TRUNCATE, and DELETE without WHERE, unless `--allow-destructive` is given after review.

## 0016 specifics

| Change | Risk | Mitigation |
|---|---|---|
| 13 new tables, triggers, CHECKs | None on existing data | Additive |
| `payment_refunds.status`: `pending → processing`, `succeeded → completed` (+ `completed_at` backfilled from `updated_at`) | **Old code writes `pending`/`succeeded`, which the new CHECK refuses** | **Not rolling-deploy safe for refunds.** Deploy as below |
| Drop `payment_refunds_one_per_payment`, add partial unique (one *live* refund) | Between the drop and the add, two refunds could race | Same transaction: there is no gap |
| `admin_approvals` status CHECK replaced (adds `executing`) | Old code never writes `executing` | Safe |
| `payments.ledger_status` CHECK | Fails if any row holds another value | Pre-check below |
| `sandbox_provider_payments` new columns | Sandbox only | — |

### Deploy order for 0016

1. **Pre-checks** (must return 0):
   ```sql
   select count(*) from payments where ledger_status not in ('not_posted','posted','needs_review');
   select count(*) from payment_refunds where status not in ('pending','succeeded','failed');
   ```
2. Take a backup or PITR marker, and record the fingerprint (`tests/phase17/migration.test.ts` shows the query set).
3. **Pause refunds.** Refunds are admin/merchant initiated and rare, so announce a short window. Payments and credit continue.
4. Apply the migration. Measured: 208–301 ms on PGlite with fixture data; 1,319 ms for all 17 migrations from empty on PostgreSQL 16.15. On a real database the cost is dominated by the refund `UPDATE` (proportional to refund rows), so it is expected to be seconds. This is MODELED; it has not been measured on production volume.
5. Deploy the new code to all instances.
6. Resume refunds. Compare the fingerprint again: counts and sums must be identical.
7. Run the integrity monitor (`/api/internal/jobs/integrity`). Expected: 0 new findings.

### Rollback

- **Before step 5:** the migration is one transaction; restoring the backup or PITR marker is the rollback. Do not hand-write a reverse migration for financial tables.
- **After step 5:** roll forward. New refund rows have the new statuses, and the old code cannot read them correctly.

## Evidence

| Check | Label | Source |
|---|---|---|
| 0016 on a database with pre-Phase-17 data: fingerprint identical, refunds renamed, ledger and payments untouched | VERIFIED (PGlite) | `tests/phase17/migration.test.ts` |
| All 17 migrations apply on PostgreSQL 16.15 | VERIFIED | `pg.finance.test.ts` run, 1,319 ms |
| 0016 on a production-sized database | NOT_TESTED | No production database exists |
