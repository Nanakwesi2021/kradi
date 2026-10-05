# Phase 16: scale readiness report

Date: 2026-10-05 · Version 0.16.0 · Evidence labels: **MEASURED** · **VERIFIED** (by a passing test) · **MODELED** · **UNVERIFIED** · **NOT_TESTED**

## Executive summary

**Decision: NO-GO for production at scale.** The reasons are operational, not financial:
- no production environment exists;
- no monitoring backend or alert routing;
- nobody is on call;
- no scheduler is deployed;
- no SMS provider, so OTP sign-in cannot work in production;
- backups have been drilled only locally.

These hit five Phase 16 NO-GO criteria directly. They are listed under P1.

The **application** is in a markedly stronger state than at the start of the phase:

1. **Phase 14 (found uncommitted in the tree) was broken and unsafe.**
   - 288 of 371 tests failed: its migration re-created Phase 9–13 objects, and its journal timestamp made the migrator *skip* it on existing databases.
   - API keys resolved to an arbitrary shop of the merchant, carried the owner role, and were accepted on every merchant and portal route.
   - POSTs with a key were blocked by CSRF anyway.
   - Webhooks were signed with the platform secret instead of the endpoint's, called merchant URLs inside a database transaction holding locks, had no SSRF protection, and shipped untranslated UI.

   All of this is fixed and tested (§Remediation).
2. **First PostgreSQL validation of the platform.** All 16 migrations apply on PostgreSQL 16, verified with the new reviewed runner. The financial invariants hold under true parallelism:
   - 200 racing operations on one account gave the exact balance;
   - 300 concurrent duplicates produced one row;
   - 50 concurrent reversals produced one reversal;
   - 500 cross-tenant attempts were all refused, with nothing written;
   - zero integrity findings after load, stress and a backup restore.
3. **Reliability machinery now exists:**
   - request and trace ids everywhere;
   - liveness/readiness/deep health;
   - DB-backed rate limits that work across instances;
   - circuit breakers and timeouts on every provider;
   - a job runner with run history and no overlap;
   - poison-event isolation;
   - a set-based integrity monitor that never repairs;
   - a hardened DB pool;
   - a reviewed migration runner;
   - CI with a bundle budget and a nightly PostgreSQL suite.
4. **Measured capacity:** one application instance serves about 115–200 req/s of mixed traffic. Past saturation it degrades by latency, **with zero errors up to 800 concurrent users**. That is about 2,000 active shops per instance at modelled peak demand (MODELED).

No P0 issue remains open in the code. No financial-integrity issue was found in Phases 1–13 code under any test.

## Current architecture

See CURRENT_PRODUCTION_ARCHITECTURE.md (a box-by-box inventory, with what is NOT PRESENT) and SERVICE_DEPENDENCY_MAP.md (criticality, failure domains, data-loss analysis).

In one line: a stateless Next.js 16 app and a single PostgreSQL 16 primary, with PostgreSQL outbox tables as queues and external providers (SMS, payments, AI, merchant endpoints) behind breakers. There is no cache, no broker, no CDN, no CI/CD before this phase, and no deployment.

## Reliability posture

| Property | Evidence |
|---|---|
| Money never waits on a provider | VERIFIED: notification, webhook and payment failure isolation tests (phase4, phase16) |
| Exactly-once financial effect | VERIFIED on PostgreSQL: 300-way duplicate storm → 1 row; 200 parallel operations on one account → exact; 50-way reversal race → 1 |
| Outbox: an event exists iff the money committed | VERIFIED (phase4 outbox tests) |
| Bounded retries everywhere; dead letters visible | VERIFIED: notifications 5 → failed; webhooks 8 → dead; events 5 → dead letter; device 5 → FAILED |
| Crash safety of workers | VERIFIED: leases (notifications 5 min, webhooks 60 s), disjoint SKIP LOCKED claims |
| Poison message cannot block a queue | VERIFIED (new): per-event savepoint |
| Scheduled job overlap / crash | VERIFIED: partial unique index on running jobs; timed-out runs closed |

## Availability

No production, so no availability is MEASURED. SLOs and targets are in SLO_SLA_SLI.md and the error budget policy in ERROR_BUDGET_POLICY.md. In the lab there were 0 × 5xx across all profiles: 13,800 mixed requests (full run), up to 800 concurrent users (MEASURED).

## Performance

**HTTP against the production build** (`next start` + PostgreSQL 16, 2M-row dataset, idle, 30 runs per step; MEASURED, `docs/perf/phase16-http.json`):

| Journey step | TTFB p50 / p95 |
|---|---|
| Merchant: login page | 10.4 / 17 ms |
| Merchant: dashboard `/m` | 12.3 / 16.4 ms |
| Merchant: customer page | 11.5 / 12.9 ms |
| Merchant: search API | 5.5 / 6.6 ms |
| Merchant: credit | 34.5 / 58 ms |
| Merchant: payment | 27.2 / 77.6 ms |
| Merchant: receipt page | 11.3 / 14.5 ms |
| Customer: balance `/c` | 10 / 12.1 ms |
| Customer: history | 10.2 / 22 ms |
| Customer: `/api/me/accounts` | 6.7 / 7.1 ms |
| Admin: `/admin` | 233 / 243 ms |
| Admin: search | 29.8 / 31.2 ms |
| Admin: merchant | 9.8 / 11.5 ms |
| Admin: shop | 6.8 / 7.4 ms |

**Client.** First-load JS was 249–262 KB gzip on every page; it is now **181–194 KB** after the dictionary fix. CSS is 5 KB gzip. Full budget: PERFORMANCE_BUDGET.md.

**NOT_TESTED:**
- time-to-interactive on real low-end phones, Lighthouse, and 3G;
- offline startup (the embedded browser refused service-worker registration, so the PWA install path is UNVERIFIED in this phase; the logic is unit-tested in Phase 6).

## Database

All 16 migrations apply on PostgreSQL 16.15 (VERIFIED with `scripts/migrate.ts`). Hot queries at 2M rows run in 0.06–0.3 ms; the organization total over 300 shops takes 36 ms (MEASURED, EXPLAIN ANALYZE). Two index defects were fixed, and the remaining audit is in DATABASE_SCALE_PLAN.md:
- audit-log JSON lookups without an index or limit;
- the event queue sorting its whole backlog: 26.6 ms → 0.32 ms.

## Ledger scalability

| Property | Evidence |
|---|---|
| Write path | Materialised balance updated in the same transaction as the immutable row, under one account lock |
| Concurrency | VERIFIED under true parallelism: 200 operations including duplicates on one account in 1.2 s, exact balance, unbroken chain |
| Balance queries | Shop outstanding: index-only, 0.12 ms |
| Integrity monitoring | Full run over 2M rows: 8.8 s; incremental: 1.3 s (MEASURED) |
| Growth | MODELED to ~550M rows/year at 100×. Partitioning is planned at ~300M rows (DATABASE_SCALE_PLAN.md) |

## API scalability

The application is stateless. Sessions, rate limits, locks and queues all live in PostgreSQL, so horizontal scaling needs no sticky sessions.

| Fact | Evidence |
|---|---|
| Saturation of one instance | ≈ 115–200 req/s (MEASURED, in-process). The CPU of one Node process is the bottleneck, not the database |
| Behaviour past saturation | Graceful (no errors) |
| Multi-instance throughput | NOT_TESTED. Instances share only the DB, whose per-query cost was sub-millisecond |

## Queue reliability

QUEUE_ARCHITECTURE.md covers every queue: producer, consumer, lease, retry, max attempts, dead letter, ordering and idempotency.

**New in Phase 16:**
- job runner + `job_runs`;
- poison-event isolation;
- webhook queue rebuilt (leases, fairness, dead letters);
- export jobs picked up by the scheduler, with lost workers closed.

**UNVERIFIED:** behaviour with the PostgreSQL server stopped mid-run (by construction every claim is transactional, but it was not chaos-tested with a stopped server).

## Offline sync

| Fact | Evidence |
|---|---|
| Idempotency and tenancy | VERIFIED (Phase 6/13 suites) |
| Large queues | VERIFIED: 10,000 pending operations drained in bounded runs on PGlite (Phase 6) |
| Sync batch cost on PostgreSQL | MEASURED: a 5-operation batch has p95 134 ms single-user and 2.1 s at 50 concurrent users |
| Gap | **No hard cap on a device's queue size (P3).** Server alerts cover large and old queues |

## Payments

No provider is configured (NOT CONFIGURED). Mechanics, validated with the sandbox:
- the provider timeout → the payment fails cleanly, nothing is posted, and the circuit then fails fast without calling the provider (VERIFIED, new test);
- delayed and duplicate webhooks, needs-review and refunds (VERIFIED, Phase 5).

KREDI keeps its internal payment state apart from the provider's. Details: PAYMENT_RUNBOOK.md.

## Billing

Plans and subscriptions exist; **collection does not**. The billing resilience scenarios (renewal, dunning, invoice, refund, billing webhooks) are **NOT_TESTED: not built.**

Customer credit is independent of platform billing (VERIFIED, `phase13/billing-staff`). Details: BILLING_RUNBOOK.md.

## Notifications

| Fact | Evidence |
|---|---|
| Queue-based, deduplicated per event, retried with backoff, bounded | VERIFIED |
| Provider calls get a breaker and a 15 s timeout | New |
| Failure never blocks money | VERIFIED |
| Provider | NOT CONFIGURED, which makes **OTP sign-in in production impossible (P1)** |
| Per-tenant daily SMS cap | Missing (P3) |

## Webhooks

Rebuilt:
- per-shop endpoints, sealed per-endpoint secret, timestamped HMAC signature;
- SSRF guard at registration and at delivery (DNS resolution);
- delivery outside transactions with leases;
- backoff with jitter, a circuit for failing endpoints, per-endpoint fairness;
- dead letter, retry and replay (same event id), 90-day history;
- an allow-listed versioned payload.

14 tests (VERIFIED). Residual DNS-rebinding window: P2.

## Observability

OBSERVABILITY_ARCHITECTURE.md. Built and VERIFIED:
- request/trace/actor/shop ids in every log line;
- W3C traceparent in and out;
- redaction (a key named `code` used to swallow every API error code: fixed);
- per-route p50/p95/p99;
- deep health with jobs, webhooks, integrity and circuits;
- liveness/readiness semantics.

**Not present: log shipping, metrics store, tracing backend, error tracker, dashboards, alert router (P1).**

## Capacity

CAPACITY_PLAN.md: about 2,000 active shops per instance at the modelled peak of 0.032 req/s per shop (MODELED, from the MEASURED saturation point).
- The 10× tier (1,000 shops, 100k customers, 2M rows) is the size actually loaded and tested.
- 25×–100× are MODELED only.

## Cost

COST_OBSERVABILITY.md. Every driver has a usage signal in the database or the logs. **No prices are known (no contracts), so no cost is MEASURED.**

## Disaster recovery

MEASURED locally on PostgreSQL 16 with `scripts/dr-drill.sh`:

| Step | Result |
|---|---|
| `pg_dump` of 1.46 GB | 20 s → 190 MB |
| `pg_restore -j 4` | 40 s |
| Fingerprint of source vs restore (counts, sums, md5 over 2,012,839 ledger rows) | Identical |
| Readiness on the restore | OK |
| Full integrity monitor on the restore | 14.5 s, 0 findings |

**NOT_TESTED:** managed PITR, cross-region restore, and restore at 100× size.

## Chaos testing

| Failure injected | Result | Evidence |
|---|---|---|
| Worker crash mid-delivery (webhooks, notifications) | Re-delivered after lease, once per claim | VERIFIED |
| Concurrent workers | Disjoint claims | VERIFIED |
| Poison event | Isolated, dead-lettered after 5 | VERIFIED |
| Provider timeout (payments), hanging endpoint (webhooks), provider outage (SMS) | Fail fast, bounded, money untouched | VERIFIED |
| Scheduled job crash | Closed `timed_out`, next run proceeds | VERIFIED |
| DNS to a private address | Refused | VERIFIED |
| Connection exhaustion / overload (800 users, pool 20) | Queueing, 0 errors | MEASURED |
| Database stopped mid-traffic; network partition DB↔app; cache outage (no cache) | — | NOT_TESTED / not applicable |

## Financial chaos

| Scenario | Result |
|---|---|
| Failure during credit/payment (server commits, response lost → retry) | One effect (VERIFIED Phase 6, and the duplicate storms here on PostgreSQL) |
| Reversal race | One reversal (MEASURED, PostgreSQL) |
| Webhook processing failure | Ledger untouched (VERIFIED) |
| Offline sync replay after a restore | Idempotent (by design, Phase 6 tests; the restore drill shows the operation keys survive) |
| Partial ledger corruption injected | Detected, never repaired (VERIFIED) |
| Cross-tenant ledger row | **Impossible: the composite FK refuses it even with triggers disabled** (VERIFIED) |

## Data integrity

DATA_INTEGRITY_MONITORING.md: 9 checks, references `INT-…`, an alert hook, no auto-repair, read-only bounded transactions. Zero findings after every PostgreSQL run and after the restore.

## Security under load

| Scenario | Result (MEASURED) |
|---|---|
| 500 concurrent cross-tenant attempts | 500 × 404, 0 rows written |
| Flooding user | Rate-limited (304 × 429 of 1,500) while another shop's p95 stayed at 18 ms |

API key scope and revocation, and webhook SSRF are VERIFIED. No authorization, audit or validation was removed for performance.

## Deployment reliability

| Item | State |
|---|---|
| CI | Added: `.github/workflows/ci.yml` (types, lint, tests, build, bundle budget; nightly PostgreSQL load/concurrency suite). Not yet run on GitHub: no remote run has been observed (UNVERIFIED) |
| Migrations | Reviewed runner with an advisory lock, hash-based planning, out-of-order and destructive-statement refusal (VERIFIED on PostgreSQL) |
| Rollback, smoke tests, canary policy | PRODUCTION_RUNBOOK.md |
| Real deploy and rollback | NOT_TESTED (no infrastructure) |

## Measured results (files)

| File | What |
|---|---|
| `docs/perf/phase16-postgres.json` | Dataset, profiles A–E, stress, financial concurrency, cross-tenant, noisy neighbour, query plans, integrity timings |
| `docs/perf/phase16-http.json` | HTTP journeys (TTFB/total p50/p95), first-load JS/CSS per page |
| `docs/perf/phase16-dr-drill.json` | Backup/restore timings and fingerprints |
| `docs/perf/budget.json` | The enforced bundle budget |

**Load profiles** (in process, one instance, pool 20, 2M rows; p95 for credit/payment):

| Profile | Users | Req/s | Overall p50 / p95 / p99 | Credit / payment p95 | 5xx |
|---|---|---|---|---|---|
| A small shop | 1 | 47 | 14 / 71 / 99 ms | 38 / 23 ms | 0 |
| B growing merchant | 10 | 113 | 56 / 332 / 461 ms | 120 / 160 ms | 0 |
| C multi-shop organization | 50 | 116 | 261 / 1,483 / 2,082 ms | 479 / 479 ms | 0 |
| D enterprise (100 of 300 shops) + organization report | 100 | 120 | 546 / 3,268 / 3,966 ms | 887 / 962 ms | 0 |
| E platform spike | 200 | 135 | 975 / 5,307 / 5,724 ms | 1,213 / 1,210 ms | 0 |
| Stress | 400 | 127 | 2,042 / 9,481 / 11,359 ms | 2,518 / 2,516 ms | 0 |
| Stress | 800 | 141 | 3,724 / 17,041 / 21,360 ms | 5,588 / 5,555 ms | 0 |

The overall p95/p99 are dominated by the sync batches (5 money operations each). Profiles A–C of the full run overlapped with a unit-test run on the same machine, which depressed throughput (the smoke run without contention reached ~197 req/s); the figures are kept as recorded.

## Modeled results

CAPACITY_PLAN.md tiers 2×–100×; storage growth; SMS and log volume; partitioning trigger (~300M rows); full-integrity duration at scale (~40 min at 548M rows); organization report beyond 300 shops.

## Unverified areas

- Production anything.
- Multi-instance runs.
- Real HTTP under concurrency (the HTTP runs were single-client).
- Real phones, 3G, TTI, offline PWA install.
- Managed PITR.
- Cross-region restore.
- Database stopped mid-traffic.
- Real SMS, payment and billing providers.
- CI on GitHub.
- French and Arabic native review of the new Developers strings.

## P0 findings

**Found and fixed:**

| # | Finding | Fix | Test |
|---|---|---|---|
| P0-1 | Phase 14 migration re-created existing objects (the suite failed: 288 tests), and its timestamp made drizzle **silently skip** it on existing databases | Rewritten additive 0014, journal fixed, runner and test reject out-of-order and duplicate creates | `reliability › migration safety` |
| P0-2 | API keys bound to an arbitrary shop of the merchant, with the owner role, accepted on all merchant **and customer-portal** routes | Keys bound to one shop, manager at most, `/api/v1` only with scopes, creator must remain an active owner | `platform › API keys` (5 tests) |
| P0-3 | Webhook delivery: no SSRF protection (could reach internal or metadata addresses); HTTP calls inside a DB transaction holding row locks for up to 50 × 10 s | SSRF guard (registration and DNS at delivery); claim with lease, deliver outside transactions | `platform › webhooks` (9 tests) |

**Open: none in code.**

## P1 findings (open: launch blockers)

| # | Finding | Owner role |
|---|---|---|
| P1-1 | No production environment, deployment, or hosting decision | Platform owner |
| P1-2 | No monitoring backend, log shipping, error tracker or alert routing; SLOs cannot be measured | Engineering lead |
| P1-3 | No people on call; every alert owner is a role only | Engineering lead |
| P1-4 | No scheduler calling `/api/internal/jobs/*` (retries, expiry, integrity, purges stop without it) | Platform owner |
| P1-5 | No SMS provider: OTP sign-in cannot work in production; receipts are skipped | Product owner |
| P1-6 | Backups and PITR not configured or drilled on managed infrastructure (only a local drill) | Platform owner |

## P2 findings

| # | Finding |
|---|---|
| P2-1 | Organization report for 300 shops takes 2.3–2.9 s under load (budget 1 s). Fix: daily per-shop aggregates |
| P2-2 | Webhook DNS-rebinding window between the address check and the connection. Fix: pin the vetted IP in a custom agent |
| P2-3 | Metrics and circuit state are process-local. Fix: export to OpenTelemetry/Prometheus |
| P2-4 | Capacity is measured for one instance only; multi-instance and HTTP-at-concurrency runs are not done |
| P2-5 | Client performance on real devices (TTI, 3G, offline start) not measured |

**Fixed in this phase:**
- **P2-F1:** all dictionaries in every page bundle (−68 KB gzip JS per page).
- **P2-F2:** missing audit-log indexes and an unbounded lookup.
- **P2-F3:** event-queue sort (26.6 → 0.32 ms).
- **P2-F4:** poison event blocking dispatch.
- **P2-F5:** pool without timeouts.
- **P2-F6:** API error codes redacted from logs.
- **P2-F7:** exports stuck after a worker crash.
- **P2-F8:** a time-of-day-dependent test (failed every evening during reminder quiet hours).

## P3 findings

| # | Finding |
|---|---|
| P3-1 | No hard cap on a device's offline queue (server alerts exist) |
| P3-2 | No per-tenant daily SMS cap for receipts |
| P3-3 | Customer `%term%` search will need a trigram index above ~10k customers per shop |
| P3-4 | Organization staff list bounded by plan, not by a LIMIT |
| P3-5 | A duplicate SMS is possible after a worker crash (at-least-once) |
| P3-6 | Redundant `events_unpublished_idx` (drop in a contract release) |
| P3-7 | The 7-day device-cache expiry has no dedicated test |
| P3-8 | Development without `KREDI_SECRET` uses a per-process secret, so webhook secrets do not survive a dev restart; rotating `KREDI_SECRET` in production requires re-issuing webhook secrets (documented) |
| P3-9 | `audit.json` (an `npm audit` dump) is left untracked in the repository root |

## Remediation completed

**Code:**
- `src/server/observability/{context,health}.ts`
- `src/server/resilience/{rate-limit,breaker,timeout}.ts`
- `src/server/jobs/{runner,index}.ts`
- `src/server/integrity/checks.ts`
- `src/server/webhooks/{engine,manage}.ts` (rebuilt)
- `src/server/auth/api_keys.ts` (rebuilt)
- `src/server/admin/reliability.ts`
- `src/server/api/handler.ts`: trace, API key scopes, rate limits, error codes
- `src/server/db/client.ts`: pool bounds
- `src/server/domain/notifications.ts`: savepoint per event, breaker
- `src/integrations/payments/provider.ts`: breaker and timeout
- `src/server/intelligence/ai/provider.ts`: breaker
- `src/server/admin/exports.ts`: recovery
- `src/i18n/{runtime,shared}.ts` and `translate.ts`: single-language client dictionary
- Developers UI rebuilt with translations (`src/features/developers`, 3 pages)

**Routes:**
- `/api/health/{live,ready}`
- `/api/internal/jobs/[job]`
- `/api/m/developers/*` (6)
- `/api/admin/{reliability,integrity,integrity/[ref],outbound-webhooks,outbound-webhooks/[id],jobs,jobs/[job]}`
- `/api/v1/*`: scopes

**Data:** migrations 0014 (rewritten) and 0015 (additive).

**Tooling:**
- `scripts/migrate.ts`
- `scripts/dr-drill.sh`
- `scripts/http-journeys.mjs`
- `scripts/check-bundle.mjs`
- `.github/workflows/ci.yml`

**Tests:** `tests/phase16/{platform,reliability,pg.load,pg.restore}.test.ts`, plus `tests/setup.ts`.

**Docs:** the 23 required documents plus ENTERPRISE_API.md, HANDOFF.md, CHANGELOG.md.

## Remaining risks

1. **Operational blindness at launch.** Without P1-2 and P1-3, a money incident would be found by a merchant, not by KREDI.
2. **No SMS provider.** This blocks sign-in itself.
3. **Capacity numbers are single-instance lab numbers.** Real networks, TLS and phones add latency that was not measured.
4. **The organization report is slow for large organizations.**
5. **Phase 15 does not exist in this repository.** This phase followed Phase 14, which was found uncommitted and partially broken. Anything Phase 15 was meant to deliver is absent.

## Production capacity estimate

| Basis | Estimate |
|---|---|
| MEASURED: one instance | ≈ 115–200 req/s mixed. Money p95 ≤ 500 ms up to ≈ 50 back-to-back users |
| MODELED: per instance | ≈ 2,000 active shops at peak (0.032 req/s per shop, from assumptions to be replaced by pilot data) |
| MODELED: a 2-instance deployment (N+1) on one primary | Covers the 10× tier (1,000 shops) with margin |
| MEASURED: database at that size | 2M ledger rows; every hot query < 1 ms except organization aggregates |
| Beyond 25× (2,500 shops) | MODELED only. **Not empirically validated: no claim is made** |

## GO / NO-GO

| NO-GO criterion | State |
|---|---|
| Financial corruption under concurrency | Not observed (MEASURED on PostgreSQL) ✔ |
| Duplicate financial posting | Not observed (MEASURED) ✔ |
| Lost financial transactions | Not observed; outbox ✔ |
| Cross-tenant access under load | Not observed (MEASURED) ✔ |
| Unrecoverable queue state | Bounded retries, dead letters, leases ✔ |
| Unrecoverable database failure | Local restore VERIFIED; **managed backup/PITR not configured** ✘ |
| Missing production monitoring | **✘ (P1-2)** |
| Critical alerts without owners | **✘ (P1-3)** |
| No tested backup recovery | **Partially ✘** (local only, P1-6) |
| Severe collapse under expected load | Not observed: graceful latency, 0 errors ✔ |
| Unbounded queue growth | Server queues bounded; device queue uncapped (P3) ~ |
| Uncontrolled resource exhaustion | Rate limits, quotas, timeouts ✔ |
| Critical rollback failure | Not tested on infrastructure ~ |
| Split-brain financial writes | Single primary by design ✔ |
| Critical observability blind spot | **✘ (no backend, no scheduler, P1-2 / P1-4)** |
| P0 reliability/security issue | None open ✔ (3 found and fixed) |

**Phase 16 is NO-GO for production scale.** The code meets the financial, tenancy and resilience criteria with evidence. The platform cannot be operated yet.

**Exit criteria to reach GO.** Close P1-1 to P1-6, then rerun:
- the smoke tests and `scripts/dr-drill.sh` on the real infrastructure;
- the nightly PostgreSQL suite on the production-class database;
- one week of measured SLOs on a pilot.

## Recommended Phase 17

**"Production foundation and first operated pilot":**
1. Choose hosting: managed PostgreSQL 16 with HA, PITR and cross-region copies, plus two app instances behind a load balancer.
2. Run a scheduler for `/api/internal/jobs/*`.
3. Integrate an SMS provider (OTP + receipts).
4. Ship logs; add an OpenTelemetry metrics exporter, an error tracker and an alert router wired to ALERTING_POLICY.md.
5. Name the rota.
6. Run CI on GitHub and deploy through it with the canary policy.
7. Drill backup/PITR on the real database.
8. Run a synthetic shop and synthetic checks.
9. Run a pilot with SLO measurement.
10. Fix P2-1 (organization aggregates) and P2-2 (IP pinning).
11. Run a multi-instance HTTP load test from a separate machine.

## Exact commands executed (this phase)

```text
# Baseline and gates (sandbox, PGlite in memory)
npx tsc --noEmit                  → exit 0
npx eslint .                      → 0 problems (after fixes; was 2 errors, 13 warnings from Phase 14)
npx vitest run                    → before: 37 files failed, 288 tests failed / 371
                                    final: 45 passed, 6 skipped (51 files); 389 passed, 22 skipped (411 tests)
npx next build                    → success (Next.js 16.3.8, Turbopack)
node scripts/check-bundle.mjs     → total client JS 344 KB gzip, largest chunk 70 KB: PASS

# PostgreSQL 16.15 (local, Unix socket; started in the terminal because the sandbox forbids shared memory)
initdb -D .data/pg16 -U kredi --auth=trust -E UTF8
postgres -D .data/pg16 -c listen_addresses='' -c unix_socket_directories=$PWD/.data/pgsock -c max_connections=200 -c shared_buffers=512MB
createdb kredi_load
node scripts/migrate.ts && node scripts/migrate.ts --apply && node scripts/migrate.ts   → 16 applied, then "up to date"
PG_LOAD=1 PG_LOAD_SHOPS=450 PG_LOAD_CUSTOMERS=5 KREDI_DB_POOL_MAX=20 npx vitest run tests/phase16/pg.load.test.ts  → smoke (7/8; the 1 failure was test arithmetic, fixed)
PG_LOAD=1 KREDI_DB_POOL_MAX=20 npx vitest run tests/phase16/pg.load.test.ts → 8/8 passed (first attempt stopped by the new statement_timeout during the bulk seed, so the seed now lifts it locally)
scripts/dr-drill.sh $PWD/.data/pgsock kredi_load kredi_restore → fingerprint IDENTICAL; restore test 1/1 passed
next start -p 3210 (DATABASE_URL=kredi_load) + node scripts/http-journeys.mjs → before/after the bundle fix
psql … explain (analyze, buffers) <event dispatch query> → 0.319 ms with events_dispatch_queue_idx
createdb kredi_final; node scripts/migrate.ts --apply → 16 applied in 536 ms; re-run → "up to date"
node scripts/migrate.ts on kredi_load (0015 edited after it was applied there) → refused: "0015 … OUT OF ORDER", exit 1 (no silent skip)
Browser (production build, 127.0.0.1:3210): French → Arabic switch verified, /m/carnet and Developers pages render in Arabic
```

**Environment:**
- macOS laptop (darwin x64), Node 24.14.1, PostgreSQL 16.15 (Homebrew), Next.js 16.3.8;
- load generator and application in the same process;
- no network or TLS between client and server.

**Infrastructure assumptions:**
- managed PostgreSQL with HA standby and PITR;
- ≥ 2 stateless instances;
- an external scheduler;
- a provider region near Morocco.

None of these exist yet.
