# Capacity plan (Phase 16 §45–§46, §60–§61)

**Labels:**
- **MEASURED** comes from Phase 16 runs (`docs/perf/phase16-postgres.json`, `phase16-http.json`, `phase16-dr-drill.json`).
- **MODELED** is arithmetic on the stated assumptions.
- Nothing beyond one application instance and 2,000,000 ledger rows has been tested empirically. **Every tier above 10× is MODELED only.**

## What one instance can do (MEASURED, lab)

| Metric | Value |
|---|---|
| Saturation throughput, mixed workload (25% credit, 15% payment, 20% search, 15% ledger, 15% summary, 10% sync of 5 operations) | **≈ 115–200 req/s.** 113–141 req/s in the full 2M-row run, where the load generator shared the CPU; 180–197 req/s in the smaller smoke run |
| Bottleneck | Node.js CPU of the single process (generator and app in one process). PostgreSQL was not saturated: index lookups took 0.06–0.3 ms, and money p95 at 10 users was 120–170 ms |
| Behaviour past saturation | Latency grows, **no errors**: 0 × 5xx at 200, 400 and 800 concurrent users. p95 for money writes was ≈ 1.2 s at 200 users and ≈ 5.6 s at 800 (pure queueing) |
| Money p95 ≤ 500 ms holds up to | ≈ 50 concurrent busy users (each issuing requests back to back) |
| Planning figure | **70 req/s per instance** (≈ 60% of the measured saturation): the budget used below |

## Demand assumptions (MODELED, to be replaced by pilot data)

| Assumption | Value | Source / reason |
|---|---|---|
| Money operations per active shop per day | 150 (credits + payments) | Neighbourhood shop, from the master spec's target user; not measured in production |
| Reads per money operation | 4 (customer page, search, ledger, summary) | UI flows |
| Customer portal requests per shop per day | 20 | 100 customers, 20% look daily |
| Peak hour share of daily traffic | 15% | Evening shopping peak, assumed |
| ⇒ Peak requests per shop | (150 × 5 + 20) × 15% / 3600 ≈ **0.032 req/s** | |
| Ledger growth per shop | 150 rows/day ≈ 55,000 rows/year | |
| Storage per ledger row, including indexes and accounts | ≈ 730 bytes | MEASURED: 1.46 GB / 2.0M rows |
| Notifications | ≤ 1 per money operation when enabled (receipts), plus reminders under the policy cap | Phase 12 policy |
| Webhooks | 0.1 per money operation (few shops integrate) | Assumed |
| Logs | ≈ 0.6 KB per request line | MEASURED line sizes |

## Tiers (MODELED)

The "current" tier is the **planning baseline of 100 active shops** (pilot scale). There is no production traffic to measure.

| Tier | Active shops | Customers | Peak req/s | App instances (70 req/s each, N+1) | Ledger rows / year | DB growth / year | Peak ledger writes/s | SMS / day (if all receipts on) | Logs / day |
|---|---|---|---|---|---|---|---|---|---|
| Current (baseline) | 100 | 10k | 3.2 | 2 | 5.5M | 4 GB | 0.6 | 15k | 0.5 GB |
| 2× | 200 | 20k | 6.4 | 2 | 11M | 8 GB | 1.3 | 30k | 1 GB |
| 5× | 500 | 50k | 16 | 2 | 27M | 20 GB | 3 | 75k | 2.5 GB |
| 10× | 1,000 | 100k | 32 | 2 | 55M | 40 GB | 6 | 150k | 5 GB |
| 25× | 2,500 | 250k | 80 | 3 | 137M | 100 GB | 16 | 375k | 12 GB |
| 50× | 5,000 | 500k | 160 | 4 | 274M | 200 GB | 31 | 750k | 25 GB |
| 100× | 10,000 | 1M | 320 | 6 | 548M | 400 GB | 63 | 1.5M | 50 GB |

### Empirical anchors

- **10× (1,000 shops, 100k customers)** matches the dataset Phase 16 loaded: 1,000 shops / 100k accounts / 2M rows, about 3–4 months of ledger at this tier.
- **Verified at that size:**
  - every financial property (concurrency, idempotency, reversal race, tenancy);
  - query plans in milliseconds;
  - integrity full run 8.8 s;
  - backup 20 s, restore 40 s.

## What breaks first, by tier (MODELED)

| Limit | Appears at | Mitigation (DATABASE_SCALE_PLAN.md) |
|---|---|---|
| No scheduler / monitoring / alerts | **Now** | Operational, not capacity: launch blockers |
| Organization report (300 shops ≈ 2.3–2.9 s under load) | Enterprise organizations > 100 shops: now | Daily per-shop aggregates (P2) |
| SMS cost and provider rate limits | 25× (375k/day) | Batching, WhatsApp, per-tenant notification quotas |
| DB connections (instances × 10) | 50×+ with several job workers | PgBouncer (transaction mode) |
| Nightly full integrity run (linear: ≈ 4.4 s per 1M rows ⇒ ≈ 40 min at 548M rows) | 50–100× | Full run weekly; incremental every 15 min; per-partition parallel runs |
| Ledger table size (≈ 0.5–1 billion rows, 400–800 GB) | 100× in years 1–2 | Range partitioning by `created_at` (monthly), keeping account-scoped indexes |
| `audit_logs`, `product_events` growth | 50×+ | Partitioning + archival of analytics (never of the ledger) |
| One primary's write capacity | Not reached: 63 ledger writes/s peak at 100× is far below a single PostgreSQL primary | — |

## Autoscaling policy (§46), for when infrastructure exists

| Resource | Scale on | Not on |
|---|---|---|
| App instances | Requests per second per instance > 50 (70% of the planning figure) for 5 min, **or** money-route p95 > 500 ms for 5 min. Minimum 2 (N+1), maximum bounded by the DB connection budget | CPU alone (the measured bottleneck is CPU, but latency is the user-visible signal) |
| Job workers | Queue depth: unpublished events > 500, or notifications due > 1,000, or webhook overdue > 100 | — |
| DB | Vertical, planned: CPU > 60% sustained or buffer hit < 99%; storage auto-grow with an alert at 80% | Automatic sharding: never |
| Cache | None to scale | — |

## Quotas and noisy neighbours (§60–§61)

| Resource | Control | Status |
|---|---|---|
| API (session) | 300 writes / 1,200 reads per person per minute, DB-backed across instances | **MEASURED:** a flooding user got 304 × 429 out of 1,500 requests while another shop's p95 stayed at 18 ms |
| API keys | 120/min per key, 600/min per shop | Tested (429 + Retry-After) |
| OTP | 3 per 10 min, 10 per day per phone | Existing (Phase 3) |
| Exports | 10 per hour per person (organization), max rows per export (`export_max_rows`), async jobs | Existing |
| Notifications | Reminder policy caps (cooldown, max per 30 days, quiet hours); bounded batches per run | Existing; **no per-tenant daily SMS cap** (P3) |
| Webhooks | ≤ 10 deliveries per endpoint per run; failing endpoints paced to ≥ 15 min; ≤ 5 endpoints per shop | Tested |
| AI | Budget and per-shop limits (Phase 12), circuit breaker | Existing |
| Database | `statement_timeout` 15 s per request, so one tenant's heavy query cannot hold a connection longer | Built |
| Legitimate money operations | Never throttled below human speed: 300 writes/min is about 5 per second per person | By design |
