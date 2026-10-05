# SLIs, SLOs and SLA (Phase 16 §5)

**Status of measurement:**
- **TARGET** values are commitments to aim for.
- **CURRENT MEASURED VALUE (production)** is **NOT MEASURED** everywhere, because no production environment exists.
- The **LAB** column gives what Phase 16 measured on a laptop. That shows feasibility, not production behaviour. Lab conditions: PostgreSQL 16, a dataset of 2M ledger rows, one application instance, in-process or local HTTP (docs/perf/phase16-*.json).

**No external SLA is offered yet.** A customer-facing SLA should only be signed after three months of measured production SLOs, and should then be looser than the internal SLO (for example 99.5% SLA against a 99.7% SLO).

## SLI definitions

- **Window:** 28 days rolling, unless stated.
- **Eligible requests:** all non-health API requests, *excluding* 4xx (client errors, including 429).
- **Good request:** status < 500 within the latency threshold, where one applies.

| SLI | Definition (good / eligible) | Source |
|---|---|---|
| API availability | Non-5xx / eligible requests | Request log (`event=api`), metrics backend |
| Authentication availability | Successful OTP request and verify (non-5xx; SMS provider failures count) / attempts | Logs `auth.*`, `/api/auth/*` |
| Merchant dashboard availability | `/m` and `/api/shops/summary` non-5xx | Request log |
| Customer dashboard availability | `/c`, `/api/me/accounts` non-5xx | Request log |
| Ledger operation availability | credit/payment/reversal/sync/v1 writes: non-5xx (business refusals such as limit or conflict are good) | Request log, paths |
| Latency | p50/p95/p99 server time per route class | `routeStats`, metrics backend |
| Queue failure rate | Notifications `failed` / sent + failed; webhook `dead` / delivered + dead; events dead-lettered | DB |
| Sync failure rate | Sync operations 5xx or `rejected: INTERNAL` / operations received | `sync_operations`, logs |
| Webhook failure rate | First-attempt failures / deliveries; dead letters / deliveries | `webhook_deliveries` |
| Payment processing failure rate | Payments `failed` for provider reasons / terminal payments | `payments`, `payment_attempts` |
| Ledger invariant violations | Open `critical` integrity findings | `integrity_findings` |
| Duplicate transaction rate | Ledger rows sharing (shop, operation id): impossible by constraint, so the SLI is "replayed answers that created a row" | DB constraint + integrity |
| Reconciliation failures | Reconciliation runs with mismatches; payment reconciliation findings | DB |
| Sync conflicts | Conflicts / sync operations (informational: conflicts are correct outcomes) | `sync_operations` |

## Targets

| SLO | TARGET | CURRENT MEASURED (production) | LAB (Phase 16) |
|---|---|---|---|
| API availability | 99.5% (28 d) | NOT MEASURED | 0 × 5xx in 13,800 mixed requests (full run) up to 800 concurrent users (one instance) |
| Authentication availability | 99.5% | NOT MEASURED (no SMS provider: OTP NOT CONFIGURED in production) | not load-tested |
| Merchant dashboard availability | 99.5% | NOT MEASURED | 0 errors |
| Customer dashboard availability | 99.5% | NOT MEASURED | 0 errors (HTTP journeys) |
| **Ledger operation availability** | **99.9%** | NOT MEASURED | 0 × 5xx in all ledger operations, including 200 racing operations on one account and 300 duplicate payments |
| Money write latency (credit/payment), server | p50 ≤ 150 ms, p95 ≤ 500 ms, p99 ≤ 1 s | NOT MEASURED | HTTP, idle: p50 34–37 ms, p95 66–71 ms. In process, 10 concurrent users: p95 120–160 ms; 50 users: p95 ≈ 480 ms; 100 users: p95 ≈ 0.9–1.0 s (one instance saturated) |
| Read latency (search, ledger, summary), server | p95 ≤ 300 ms, p99 ≤ 800 ms | NOT MEASURED | HTTP, idle: search p95 10.7 ms, `/api/me/accounts` p95 8 ms. 50 users: p95 233–441 ms |
| Page TTFB (merchant/customer pages) | p95 ≤ 400 ms | NOT MEASURED | HTTP, idle: p95 6–22 ms |
| Sync batch (5 operations) | p95 ≤ 2 s | NOT MEASURED | Idle p95 134 ms; 50 users p95 2.1 s; 100 users p95 4.2 s (one instance) |
| Notification failure rate | ≤ 2% failed after retries | NOT MEASURED (no provider) | n/a |
| Webhook delivery | 99% delivered within 5 min to healthy endpoints; dead letters ≤ 0.5% | NOT MEASURED | Mechanics tested (retries, dead letter, lease) |
| Payment processing failure (provider side) | ≤ 3% | NOT MEASURED (no provider) | n/a |
| **Ledger invariant violations** | **0 (no budget)** | NOT MEASURED | 0 findings after all load, stress and concurrency runs, and after a backup restore |
| **Duplicate financial effects** | **0 (no budget)** | NOT MEASURED | 0 (300-way duplicate storm → 1 row; 50-way reversal race → 1 reversal) |
| Cross-tenant access | 0 | NOT MEASURED | 500 concurrent cross-tenant attempts → 500 × 404, 0 rows |
| Reconciliation failures | 0 unexplained after 24 h | NOT MEASURED | 0 |
| Integrity check freshness | Incremental run succeeded within 30 min | NOT MEASURED (no scheduler) | Incremental 1.3 s, full 8.8 s at 2M rows |

## Error budgets

Error budget = 1 − SLO over 28 days. Policy and burn-rate alerts: ERROR_BUDGET_POLICY.md. Ledger integrity, duplicate effects and cross-tenant access have **no** budget: any occurrence is a P1.
