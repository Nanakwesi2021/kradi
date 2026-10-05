# Database runbook (Phase 16 §58)

PostgreSQL 16 is the single authority for money. **Every action here starts read-only.**

**Access:**
- **Diagnosis:** a read-only role through the bastion.
- **Writes:** `scripts/migrate.ts` only. Any other write requires a second person and an incident entry.

## Migrations (expand / contract)

| Step | Release | Example |
|---|---|---|
| Expand | N | Add a nullable or defaulted column, a new table, a new index (`IF NOT EXISTS`) |
| Deploy | N | The code writes both shapes, or reads the new one with a fallback |
| Backfill | N or N+1 | A batched job, idempotent, outside request paths |
| Verify | — | SQL counts and integrity job clean |
| Contract | N+2 (≥ 1 week later) | Drop the old column. Destructive: `scripts/migrate.ts --allow-destructive` after review |

**Commands:**

```bash
DATABASE_URL=… node scripts/migrate.ts           # plan: lists pending, refuses out-of-order and destructive
DATABASE_URL=… node scripts/migrate.ts --apply   # applies everything pending in ONE transaction, under an advisory lock
```

- **Never edit an applied migration.** The runner compares content hashes, so an edited file shows as pending and out of order.
- Large tables: create indexes first with `CREATE INDEX CONCURRENTLY <same name>` outside the migration; the migration's `IF NOT EXISTS` then skips them. This applies to 0015's audit-log expression indexes on a big `audit_logs`.
- Phase 14's draft migration had a journal timestamp older than its predecessor. drizzle silently skips such a migration, which is why the runner and `tests/phase16/reliability.test.ts › migration safety` now reject it.

## Outage (readiness `database: fail`)

| Step | Action |
|---|---|
| Symptoms | Readiness 503 on all instances; every API 5xx; devices switch to offline queueing |
| Diagnosis | Provider console: instance state, failover events, storage full? `psql` connect from the bastion |
| Safe actions | Wait for managed failover (typically 1–2 min). If storage is full, increase it (no data change). Stop the scheduler to avoid job pile-up |
| Dangerous actions | Forcing a failover without checking replication lag (may lose the last commits). Restoring from backup (DISASTER_RECOVERY.md: loses commits after the restore point) |
| Escalation | > 10 min → platform owner + provider support |
| Recovery | Readiness green. Devices replay their queues (idempotent). Scheduler back on |
| Verification | Smoke tests; `POST /api/admin/jobs/integrity`; compare ledger row counts before/after with the provider's metrics |

## Ledger mismatch (integrity finding: critical)

1. **Do not change anything.** Acknowledge the finding (`PATCH /api/admin/integrity/INT-…` with `status=acknowledged`).
2. Scope it:
   - `GET /api/admin/integrity` (all open findings);
   - per-account deep check `POST /api/admin/reconcile {shopId}`;
   - for each affected row, `GET /api/admin/transactions/:ref` (audit trail and request ids);
   - find the requests in the logs by `requestId` / `traceId`.
3. Identify the cause: application defect, manual SQL, restore, or migration. Check `audit_logs` and the provider's audit log for out-of-band sessions.
4. Correct only through the two-person correction flow (new ledger rows). Never `UPDATE` balances or ledger rows.
5. Resolve the finding with a written resolution. Write a post-incident review: this is always P1.

## Connections saturated

| | |
|---|---|
| Diagnosis | `select application_name, state, count(*) from pg_stat_activity group by 1,2;` and `select max_conn from (select setting::int max_conn from pg_settings where name='max_connections') s;` |
| Budget | instances × `KREDI_DB_POOL_MAX` (default 10) + jobs + admin < 85% of `max_connections`. With more than ~10 instances, put PgBouncer (transaction mode) in front. Session-level state is not used: advisory locks are only in `scripts/migrate.ts`, which uses its own direct connection |
| Safe | Scale the pool down per instance and out horizontally; stop BI-heavy admin use |
| Dangerous | Raising `max_connections` without memory headroom |

## Locks and long transactions

| | |
|---|---|
| Diagnosis | `select pid, now()-xact_start age, wait_event_type, left(query,120) from pg_stat_activity where state <> 'idle' order by age desc limit 20;` |
| Built-in bounds | `statement_timeout` 15 s and `idle_in_transaction_session_timeout` 30 s per app connection. Integrity checks 300 s (read-only, no row locks). Money transactions lock one `customer_accounts` row each |
| Safe | `pg_cancel_backend(pid)` on a reporting query |
| Dangerous | `pg_terminate_backend` on money transactions: they roll back safely, but the merchant sees an error and the device retries |

## Storage growth

Largest tables at scale: `ledger_transactions` (≈ 0.6 KB per row with indexes), `audit_logs`, `product_events`, `notifications`, `webhook_deliveries`. Measured: 2,000,000 ledger rows plus 100,000 accounts = 1.46 GB total database (Phase 16 load dataset). Retention purges run hourly for rate-limit windows, job runs and delivered webhooks (QUEUE_ARCHITECTURE.md). **Ledger and audit logs are never purged** (DATA_RETENTION.md).

## Backup

| | |
|---|---|
| Required | Managed PITR (WAL archiving) with ≥ 7 days, plus a daily snapshot copied to a second region, kept 35 days |
| Alert | Snapshot older than 26 h; WAL archive lag > 15 min |
| Drill | Monthly: `scripts/dr-drill.sh <socket> <source> <restore-db>`, which dumps, restores, compares a financial fingerprint (counts, sums, md5 digest of all ledger ids and balances) and runs the full integrity monitor on the restore |
| Measured (local, PG 16) | See the Phase 16 report §Disaster recovery |
