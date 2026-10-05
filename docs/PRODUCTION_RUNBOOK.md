# Production runbook (Phase 16 §51–§54, §58)

Covers the deployment pipeline (to be built), outages, latency, rollback and verification. Database specifics are in DATABASE_RUNBOOK.md.

## Deployment strategy

| Change | Strategy |
|---|---|
| UI / non-money code | Rolling deploy (instances replaced one by one behind readiness) |
| Money paths (ledger, payments, sync, auth, tenancy), migrations | **Canary**: one instance on the new build for 30 min at ≥ 5% traffic, watching money-route 5xx/p95 and integrity; then rolling. Behind a feature flag where the change allows it |
| Risky features | Feature flags (`/api/admin/flags`), per shop / pilot cohort first |
| Database schema | Expand → deploy → backfill → verify → contract, in **separate releases** (DATABASE_RUNBOOK §Migrations) |

Instances are stateless, and readiness only passes when the database is reachable and the schema is at least the build's version. A new build therefore never takes traffic against an old schema, and an old build keeps running against an expanded schema.

## Release procedure

1. CI (to be built; see the Phase 16 report §Deployment): `npm ci`, `npx tsc --noEmit`, `npx eslint .`, `npx vitest run`, `npx next build`, bundle budget (PERFORMANCE_BUDGET.md). The PostgreSQL suite (`PG_LOAD=1`) runs nightly on a disposable database.
2. `DATABASE_URL=… node scripts/migrate.ts` → **review the plan** → `--apply` (only additive migrations in a normal release).
3. Deploy the canary or rolling release.
4. Smoke tests (below) against the canary.
5. Watch for 30 min:
   - 5xx ratio and money-route p95 versus the previous hour;
   - `integrity` job result;
   - `jobs` freshness.
6. Promote, or roll back.

Owner: the engineer releasing. Rollback trigger: any P1/P2 alert, 5xx ratio > 1% on money routes, or a new integrity finding.

## Smoke tests after every deployment (§54)

Read-only against production, plus write checks on the **synthetic shop only** (never a real merchant's data):

| # | Check | Expected |
|---|---|---|
| 1 | `GET /api/health/live` | 200 |
| 2 | `GET /api/health/ready` | 200, `database: ok`, `schema: ok` |
| 3 | `GET /api/status` | 200 |
| 4 | Admin `GET /api/admin/reliability` | No CRITICAL service |
| 5 | Synthetic merchant: login → credit 1.00 MAD → payment 1.00 MAD on the synthetic customer | 200 posted, balance back to 0, references returned |
| 6 | Synthetic merchant: replay step 5's payment with the same operation id | 200 `replayed`, no new row |
| 7 | Synthetic merchant: `POST /api/sync` with one credit, then the same again | posted, then replayed |
| 8 | Synthetic customer: `GET /api/me/accounts` | The balance from step 5 |
| 9 | `POST /api/admin/jobs/integrity` | `succeeded`, no new findings |
| 10 | Webhook to the synthetic endpoint (if configured) | Delivered |

Payments: the sandbox is refused in production, so online payment cannot be smoke-tested there until a provider exists. That is NOT CONFIGURED, not "passed".

## Rollback (§53)

- **Application:** redeploy the previous build. This is safe because releases only add schema (expand), so the previous build runs on the new schema. Readiness gates traffic.
- **Database:** never "down-migrate" money tables. If a migration is wrong:
  1. stop the rollout;
  2. keep the expanded schema;
  3. ship a forward fix.

  Restoring a backup is a disaster-recovery action (DISASTER_RECOVERY.md), never a rollback, because it loses committed money operations after the backup point. Devices would replay theirs; other operations would be lost.
- **Feature flags:** turning a flag off is the fastest rollback for a flagged feature.
- **Verification after rollback:** smoke tests 1–9.

**Rollback drill status:**
- Application rollback (previous build on an expanded schema) is verified indirectly: the migration test applies 0013–0015 under the previous phases' code paths, and the full suite passes on the new schema.
- A real deploy and rollback on infrastructure: **NOT_TESTED** (no infrastructure).

## Outage (readiness failing, 5xx)

| Step | Action |
|---|---|
| Symptoms | Readiness 503 or 5xx spike; merchants see the offline banner (operations queue locally) |
| Diagnosis | Deep health → `database`. If the DB is down, go to DATABASE_RUNBOOK. Otherwise read the logs: `level=error event=api`, grouped by `path` and error name. Check the last deploy |
| Safe actions | Roll back the last deploy. Restart unhealthy instances. Scale out. Turn off a flagged feature |
| Dangerous actions | Restarting the database primary. Changing pool sizes beyond `max_connections`. Disabling rate limits |
| Escalation | 15 min without a cause → engineering lead |
| Recovery | Readiness green on all instances; devices drain their queues (sync health) |
| Verification | Smoke tests 1–9; integrity incremental clean; sync devices' oldest pending shrinking |

## Latency (money-route p95 > 1.5 s)

| Step | Action |
|---|---|
| Diagnosis | `/api/admin/reliability` → `routes` (which route?). DB: `pg_stat_activity` (waits, long transactions), `pg_stat_statements` (top total time). Instance CPU. Pool waits |
| Known behaviour (measured) | One instance saturates CPU at roughly 140–200 req/s of the mixed workload. Beyond that, latency grows (queueing) **without errors** up to 800 concurrent users (Phase 16 report). Remedy: more instances, not a bigger pool |
| Safe actions | Scale out instances (the DB had headroom in the test). Pause the `intelligence` job. Pause BI/report pages if they show in `pg_stat_statements` |
| Dangerous actions | Raising `statement_timeout`. Adding indexes without `CONCURRENTLY`. Killing backends running money transactions (they roll back safely, but the merchant sees an error) |

## Certificate and DNS

Owned by the platform owner once hosting is chosen. Alert at 14 days before expiry. The PWA continues offline during DNS/TLS incidents.
