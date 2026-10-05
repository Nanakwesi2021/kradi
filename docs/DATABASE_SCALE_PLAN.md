# Database scale plan (Phase 16 §11–§16, §47–§50)

**Principle:** one PostgreSQL primary is the authority for money. Scale it vertically and with read-only helpers long before considering anything that splits authority. Financial correctness comes before theoretical scale.

## Audit summary (Phase 16, PostgreSQL 16.15, 2M ledger rows)

| Area | Finding | Status |
|---|---|---|
| Schema | 71 tables, all migrations additive since Phase 13. All 16 migrations applied cleanly on PostgreSQL 16 for the first time (they had only run on PGlite) | VERIFIED |
| Constraints | Ledger immutability triggers; unique `(shop, operation id)`, `(account, seq)`, `reverses_transaction_id`; composite FK `(account, shop)`; checks on amount, currency and non-negative balance | VERIFIED (DATA_INTEGRITY_MONITORING.md) |
| Hot-path indexes | Account ledger, shop ledger, shop accounts, shop outstanding (index-only), organization outstanding: all 0.06–36 ms | MEASURED |
| Missing indexes found | (1) Admin reference/operation lookups filtered `audit_logs.metadata` JSON with no index and no LIMIT (full scan at scale). (2) The event dispatch queue sorted the whole backlog (26.6 ms at 25k; 0.32 ms after the fix). | **Fixed in 0015**: 3 expression indexes, LIMIT 500, partial index `events_dispatch_queue_idx` |
| Redundant indexes | `events_unpublished_idx (published_at, created_at)` is superseded by the partial index; kept until the next contract release | P3 |
| Locks | Money serialises on one `customer_accounts` row. MEASURED: 200 parallel operations on one account completed in 1.2 s, correct | VERIFIED |
| Deadlocks | Each money transaction locks one account; no multi-account transactions exist; none observed in any run | VERIFIED (by design + runs) |
| Connection pool | Was unbounded in wait time with no statement timeout. Now: max per instance (env), 5 s connection timeout, `statement_timeout` 15 s, `idle_in_transaction_session_timeout` 30 s | Fixed |
| N+1 queries | (1) `runReconciliation` checks accounts one by one (2+ queries per account): fine for one shop, unusable platform-wide; the new set-based integrity monitor replaces it for platform runs. (2) Event dispatch looks up the recipient per event (bounded batch of 100). (3) Sync applies operations one by one (correct: each is its own money transaction) | (1) mitigated; (2)(3) accepted |
| Pagination | Customer lists, ledger, audit, notifications, admin lists: cursor or bounded `limit`. Unbounded selects found: organization staff list (bounded by plan, not by code), admin lookups (fixed) | P3 for the staff list |
| Large tables | `ledger_transactions`, `audit_logs`, `product_events`, `notifications`, `webhook_deliveries`, `domain_events` | See growth below |
| Search | Customer search is shop-scoped (index on shop) and then filters ≤ the shop's accounts; `%term%` matching is fine below about 10k accounts per shop. No cross-tenant search path exists for merchants; admin search requires an admin permission | P3: trigram index if one shop exceeds ~10k customers |

## Growth (MODELED from CAPACITY_PLAN.md)

At 10,000 active shops: about 550M ledger rows per year (≈ 400 GB with indexes). One primary handles the write rate (≈ 63 rows/s peak) easily. Size, vacuum, and full scans are the pressure points.

## Strategy by stage

| Stage | Trigger | Action |
|---|---|---|
| 0: now | — | Managed PostgreSQL 16, a single primary with a synchronous standby in another zone (HA), PITR ≥ 7 days, `pg_stat_statements` on |
| 1: vertical | CPU > 60% sustained, or working set > RAM | Bigger instance (planned maintenance window; standby failover) |
| 2: pooling | instances × pool > 70% of `max_connections` | PgBouncer in transaction mode (the app uses no session state) |
| 3: read replica | Reporting/BI > 20% of primary CPU | Route **read-only reporting** (org reports, BI, exports, admin analytics) to a replica, labelled "as of" with its lag. **Never** money reads used for a decision (limits, balances before a write) |
| 4: aggregates | Organization reports > 1 s (already true above 100 shops) | Daily per-shop aggregates maintained by a job; today's numbers computed live |
| 5: partitioning | `ledger_transactions` > ~300M rows | Monthly range partitions on `created_at`. Unique constraints must include the partition key, so `(shop, operation id)` uniqueness moves to a small non-partitioned `ledger_operation_keys` table written in the same transaction (design only) |
| 6: archival | Analytics/audit tables > retention | Partition-drop of `product_events` older than the retention period; webhook deliveries already purged at 90 days. **Ledger and audit logs are never archived out of reach**: old partitions can move to cheaper storage, still queryable |
| Sharding | Only if one primary cannot hold the write load: not expected at 100× (63 writes/s) | Not planned. If ever: shard by organization, each shard with its own single authority |

## Balance performance (§16)

- Balances are **materialised** (`customer_accounts.balance_minor`), updated atomically in the same transaction as the immutable ledger row, under a row lock. They are versioned by `account_seq` and protected by the chain (`balance_after_minor`) and by triggers.
- Drift detection is the integrity monitor (every 15 min incremental, nightly full). Recovery is the correction flow (new ledger rows), never an `UPDATE`.
- No cache sits in front of balances.
- **MEASURED:** the shop outstanding total is an index-only scan in 0.12 ms; the organization total over 300 shops is 36 ms.

## Multi-region (§49–§50)

**Not required now and not implemented.** The users are in Morocco, so one region near Morocco (EU-West or EU-South) with multi-zone HA covers availability. Multi-region would add split-brain risk to the ledger for little latency gain.

If it is ever justified (regulation, or a region-loss RTO below hours):
- **active-passive** only;
- one writable primary; a cross-region asynchronous replica promoted by a human decision (DISASTER_RECOVERY.md);
- DNS failover;
- sessions in the DB (they follow the data);
- devices replay their queues idempotently after failover.

Two regions must **never** accept writes for the same ledger: there is no multi-primary, no conflict-free merge of balances. Commits not yet replicated at failover are lost to the server but recoverable from devices for offline-recorded operations, and the integrity monitor runs before reopening.

## Disaster recovery (revalidated, MEASURED locally)

| | Value |
|---|---|
| `pg_dump -Fc` of 1.46 GB (2M ledger rows) | 20 s → 190 MB |
| `pg_restore -j 4` | 40 s |
| Financial fingerprint (counts, sums, md5 over every ledger id and balance) | Identical |
| Full integrity monitor on the restore | 14.5 s, 0 findings |
| Not measured | Managed PITR restore time, cross-region copy, restore at 100× size (≈ 400 GB: plan for hours, which is why PITR and standby failover, not dumps, are the production path) |
