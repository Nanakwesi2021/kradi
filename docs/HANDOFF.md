# Handoff (2026-10-06, after Phase 20)

State: version 0.20.0 (Phases 17–20 on top of the Phase 16 baseline below). Gate results for this version: docs/PHASE_20_COMMERCE_OS_READINESS_REPORT.md. Baseline at 0.16.0 (Phase 14 repaired + Phase 16): All gates green: `npx tsc --noEmit`, `npx eslint .`, `npx vitest run` (389 passed, 22 skipped = PERF/PostgreSQL-gated), `npx next build`, `node scripts/check-bundle.mjs`. Phase 15 does not exist in this repository.

## Start

```bash
npm install
npm run dev            # http://localhost:3000 (embedded PGlite in .data/pglite, migrations auto-applied on start)
```

Only one `next dev` per folder: stop any other dev server first. A dev server started before a new migration must be restarted to apply it.

## Becoming an admin locally

With the dev server stopped (PGlite is single-process), or through any Postgres client in production:

```sql
INSERT INTO platform_admins (user_id, role, reason) SELECT id, 'platform_owner', 'bootstrap' FROM users WHERE phone = '+212…';
```

Login codes in development: `/dev/outbox`.

## Where things are

| Phase | Report | Code |
|---|---|---|
| 12 Intelligence / AI | docs/PHASE_12_INTELLIGENCE_READINESS_REPORT.md | src/server/intelligence/ |
| 13 Organizations / multi-shop | docs/PHASE_13_SCALE_READINESS_REPORT.md | src/server/org/, src/app/org, src/app/api/org |
| 14 API keys / webhooks (repaired in 16) | docs/ENTERPRISE_API.md, docs/WEBHOOK_RUNBOOK.md | src/server/auth/api_keys.ts, src/server/webhooks/, src/app/api/v1 |
| 16 Reliability / scale | docs/PHASE_16_SCALE_READINESS_REPORT.md (+ 22 runbooks/plans) | src/server/{observability,resilience,jobs,integrity}/, scripts/ |
| Architecture / decisions | docs/architecture.md, docs/decisions.md (ADR-053…064) | |

## PostgreSQL (staging, load tests)

```bash
DATABASE_URL=postgres://… node scripts/migrate.ts            # plan
DATABASE_URL=postgres://… node scripts/migrate.ts --apply    # apply
DATABASE_URL=postgres://… PG_LOAD=1 KREDI_DB_POOL_MAX=20 npx vitest run tests/phase16/pg.load.test.ts   # disposable DB only
scripts/dr-drill.sh <socket-dir> <source-db> <restore-db>
```

Scheduler (production): `POST /api/internal/jobs/{notifications|webhooks}` every minute, `integrity`, `intelligence` and `finance` every 15 min (`integrity?full=1` nightly), `commerce` every 5 min, `maintenance` hourly, with `Authorization: Bearer $KREDI_CRON_SECRET`.

## Open items (from the Phase 16 report)

1. P1 launch blockers: production environment, monitoring/alert routing, on-call rota, scheduler, SMS provider, managed backups/PITR drill.
2. Organization report > 1 s for 300-shop organizations: daily per-shop aggregates.
3. Webhook DNS-rebinding window (pin the vetted IP).
4. Subscription payment collection (Phase 10) not built.
5. Not yet measured: real devices/3G/TTI, offline PWA install, multi-instance HTTP load.
6. Native French/Arabic review (including the new Developers strings).

## Phase 17: financial infrastructure

- Report: [PHASE_17_FINANCIAL_READINESS_REPORT.md](PHASE_17_FINANCIAL_READINESS_REPORT.md). GO for record integrity; **NO-GO for real-money settlement** (no provider, no legal review).
- Code: `src/server/finance/`, admin screen `/admin/finance`, API `/api/admin/finance/*`, migration `drizzle/0016_phase17_finance.sql`.
- Everything in Domains C/D is behind the flag `finance_infrastructure` (off) and works with the sandbox provider only.
- Tests: `tests/phase17/`. PostgreSQL load: `PG_LOAD=1 DATABASE_URL=… npx vitest run tests/phase17/pg.finance.test.ts` → `docs/perf/phase17-finance.json`.
- **Deploying 0016 needs a refund pause** (FINANCIAL_MIGRATION_RUNBOOK.md).
- Finance runbooks: FINANCIAL_OPERATIONS_RUNBOOK, RECONCILIATION_RUNBOOK, SETTLEMENT_RUNBOOK.

## Phase 18: intelligence

- Report: [PHASE_18_INTELLIGENCE_READINESS_REPORT.md](PHASE_18_INTELLIGENCE_READINESS_REPORT.md). Registry: [MODEL_REGISTRY.md](MODEL_REGISTRY.md). Evaluation: [MODEL_EVALUATION.md](MODEL_EVALUATION.md).
- Code: `src/server/intelligence/{registry,features,health,repayment,evaluation,feedback}.ts`, `src/server/finance/assist.ts`; migration `drizzle/0017_phase18_intelligence.sql`.
- Predictive models run in **shadow** only. Promote only per MODEL_GOVERNANCE.md, with real outcomes.
- Evaluation (synthetic): `npx vitest run tests/phase18/eval.test.ts tests/phase18/golden.test.ts` → `docs/perf/phase18-*.json`.
- `kredi_load` (local Postgres) cannot take new migrations: it applied a draft 0015. Recreate it before the next load test.


## Phase 19: network

- Report: [PHASE_19_NETWORK_READINESS_REPORT.md](PHASE_19_NETWORK_READINESS_REPORT.md). Code: `src/server/network/`; migration `drizzle/0018_phase19_network.sql`. Flags `network_connections`, `network_directory`, `partner_platform` (all off).
- Runbooks: NETWORK_OPERATIONS_RUNBOOK, PARTNER_OPERATIONS_RUNBOOK, NETWORK_INCIDENT_RESPONSE.

## Phase 20: commerce OS

- Report: [PHASE_20_COMMERCE_OS_READINESS_REPORT.md](PHASE_20_COMMERCE_OS_READINESS_REPORT.md). Architecture: COMMERCE_DOMAIN_ARCHITECTURE.md and the 14 linked documents.
- Code: `src/server/commerce/`, UI `src/features/commerce/`, pages `/m/pos`, `/m/more/commerce/*`, `/admin/commerce`, API `/api/m/commerce/*`; migration `drizzle/0019_phase20_commerce.sql`.
- Flags `commerce_os`, `commerce_enterprise` (off) + plan entitlement (`subscription_plans.features`, or the setting `commerce_implicit_plan_features`) + owner activation.
- Scheduler: add `POST /api/internal/jobs/commerce` every 5 minutes (until it runs, admin health shows it as stale — WARNING).
- Sync protocol is now 3 (`sale` operation); older devices keep working.
- Tests: `tests/phase20/`; load: `PERF=1 npx vitest run tests/phase20/perf.test.ts` → `docs/perf/phase20-commerce.json`.
