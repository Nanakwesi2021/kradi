# PHASE 26: PRODUCTION INFRASTRUCTURE & ENVIRONMENT CONFIGURATION
## DATABASE MIGRATION EXECUTION & VERIFICATION RUNBOOK

**Execution Platform:** Antigravity  
**Tooling:** `scripts/migrate.ts`, Drizzle ORM, node-postgres  
**Target Market:** Morocco  
**Status:** Canonical Production Migration Standard  

---

## 1. Principles of Database Migration Safety

Database schema migrations in KREDI represent the highest-risk infrastructure operation. To protect production financial records and eliminate migration hazards:
1. **Never "Migrate at Boot":** Application containers starting up never run migrations automatically. Concurrent pod startups race and can corrupt metadata.
2. **Mandatory Dry-Run First:** All migration runs execute in plan-only mode (`node scripts/migrate.ts`) to verify journal hashes, timestamps, and pending files prior to application.
3. **Transactional DDL:** All pending migrations are applied within a single atomic database transaction. If any migration fails, the entire batch rolls back cleanly.
4. **Advisory Locking:** A dedicated PostgreSQL session advisory lock (`LOCK_KEY = 4242016`) guarantees that concurrent runners never conflict.
5. **Zero Silent Skips:** Journal timestamps must strictly increase. Any migration whose timestamp is out of order halts execution with an `OUT OF ORDER` fatal error.
6. **Destructive Statement Protection:** Statements containing `DROP TABLE`, `DROP COLUMN`, `TRUNCATE`, or unfiltered `DELETE` are rejected by default unless explicit review approval is signaled via `--allow-destructive`.

---

## 2. Command Reference

```bash
# 1. Validation & Dry-Run Mode (Default - Zero Database Mutations)
DATABASE_URL="postgres://..." node scripts/migrate.ts

# 2. Execution Mode (Applies pending migrations under advisory lock)
DATABASE_URL="postgres://..." node scripts/migrate.ts --apply

# 3. Reviewed Destructive Mode (Only for pre-approved schema removals)
DATABASE_URL="postgres://..." node scripts/migrate.ts --apply --allow-destructive
```

---

## 3. Step-by-Step Production Migration Sequence

```text
┌─────────────────────────────────────────────────────────────────────────────┐
│                       STEP 1: PRE-MIGRATION VERIFICATION                    │
│   1. Trigger on-demand backup snapshot of production database               │
│   2. Verify replica lag is 0s: SELECT pg_is_in_recovery();                  │
│   3. Run dry-run plan on production: node scripts/migrate.ts                │
│   4. Verify pending count and inspect exact SQL statements                  │
└──────────────────────────────────────┬──────────────────────────────────────┘
                                       │
                                       ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│                       STEP 2: ISOLATED STAGING DRILL                        │
│   1. Restore production snapshot into isolated staging database             │
│   2. Apply pending migrations: node scripts/migrate.ts --apply              │
│   3. Record execution duration (target: < 2,000 ms)                         │
│   4. Run integrity checks: node -e "runIntegrityChecks()"                   │
│   5. Run full integration suite: npm test                                   │
└──────────────────────────────────────┬──────────────────────────────────────┘
                                       │
                                       ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│                       STEP 3: PRODUCTION APPLICATION                        │
│   1. Notify on-call team and enter maintenance window                       │
│   2. Execute: DATABASE_URL=$PROD_MIGRATOR_URL node scripts/migrate.ts --apply│
│   3. Assert: "migrate: applied X migration(s) in Y ms"                      │
│   4. Query: SELECT count(*) FROM drizzle.__drizzle_migrations;              │
└──────────────────────────────────────┬──────────────────────────────────────┘
                                       │
                                       ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│                       STEP 4: POST-MIGRATION VALIDATION                     │
│   1. Execute readiness probe: curl https://api.kredi.ma/api/health/ready    │
│   2. Verify response: {"data":{"ok":true,"ready":true,"checks":{...}}}     │
│   3. Deploy new application container revision (rolling restart)            │
│   4. Monitor error rates in Sentry and Prometheus for 30 minutes            │
└─────────────────────────────────────────────────────────────────────────────┘
```

---

## 4. Rollback & Disaster Recovery Procedures

### 4.1 Non-Destructive Migrations (Expand/Contract Phase)
Because KREDI strictly adheres to the **Expand/Contract** design pattern:
- New columns are added as `nullable` or with default values.
- New tables are introduced before application code references them.
- If the new application revision fails deployment, rollback to the previous container image is safe and immediate. The old code simply ignores the new columns/tables without requiring a schema rollback.

### 4.2 Migration Failure Mid-Execution
- Because Drizzle executes all migration files within a single PostgreSQL transaction (`BEGIN ... COMMIT`), any SQL error triggers an immediate `ROLLBACK`.
- The database schema and `drizzle.__drizzle_migrations` table remain in their exact pre-migration state.
- No partial schema states can persist.

### 4.3 Catastrophic Failure / Corruption Procedure
In the event of unanticipated schema corruption:
1. Immediately switch DNS traffic to Maintenance Page.
2. Terminate application connections:
   ```sql
   SELECT pg_terminate_backend(pid) FROM pg_stat_activity 
   WHERE datname = 'kredi_production' AND pid <> pg_backend_pid();
   ```
3. Restore database from the pre-migration snapshot taken in Step 1.
4. Verify table row counts and integrity findings against pre-migration baseline.
5. Re-route application traffic and initiate post-mortem analysis.
