# Performance budget (Phase 16 §40–§42, §74)

**Rules:**
- **TARGET** is the budget. **MEASURED** is a number from a run recorded in `docs/perf/*.json`. A target without a measurement says NOT MEASURED.
- **Lab conditions (all MEASURED values):**
  - MacBook-class laptop;
  - production build (`next start`) or in-process route handlers;
  - PostgreSQL 16 on the same machine;
  - 2,000,000 ledger rows / 100,000 accounts / 1,000 shops;
  - **no network latency, no TLS, no CDN, no real phone**.

  Real users on 3G phones in Morocco will see more. Field measurement (RUM) is NOT MEASURED.

## Client (browser)

| Budget | TARGET | MEASURED (Phase 16) | Enforced |
|---|---|---|---|
| First-load JS per page (gzip) | ≤ 200 KB (stretch 150 KB) | 181–194 KB on all measured merchant/customer/admin pages, **after** the Phase 16 fix (was 249–262 KB) | CI: total client JS ≤ 380 KB gzip (measured 344 KB); largest chunk ≤ 75 KB (measured 70 KB), `scripts/check-bundle.mjs` |
| CSS (gzip) | ≤ 15 KB | 5 KB | — |
| HTML document (raw) | ≤ 150 KB | 92–137 KB (includes the one-language dictionary, ≈ 24 KB gzip, first load only) | — |
| Images | No raster images above 50 KB; icons are SVG | No raster images in the app shell | — |
| Time to interactive, mid-range Android on 3G | ≤ 5 s | NOT MEASURED (no device lab / Lighthouse run in this environment) | — |
| Offline startup (installed PWA) | Shell from cache ≤ 2 s | NOT MEASURED. Service-worker registration could not be exercised in the embedded browser used here (it refused registration); logic is unit-tested (Phase 6) | — |
| Language switch | No full reload, no lost state | VERIFIED in the browser: fr → ar on the production build, client components re-rendered, `dir=rtl`, same route | — |

**Phase 16 fix.**
- *Problem.* Every page shipped all three dictionaries (en, fr, ar) in a 68 KB gzip chunk, because shared row components imported the full translator.
- *Change.* The server now sends one merged dictionary for the user's language (`clientDictionary`). Shared components translate through a locale-keyed registry (`src/i18n/shared.ts`).
- *Result.*
  - −68 KB gzip of JavaScript per page;
  - +≈24 KB gzip of JSON in the first HTML document only (none on client navigations);
  - net ≈ −44 KB and 68 KB less JavaScript to parse.

**Remaining weight.** React and Next runtime: about 150 KB gzip in the three largest chunks. Further reduction needs route-level code splitting of the heaviest client features (assistant, QR scan, organization forms) and is P3.

## Server and API (one instance, lab)

| Budget | TARGET | MEASURED, HTTP (production build), idle | MEASURED, in-process, 10 / 50 / 100 concurrent users |
|---|---|---|---|
| Page TTFB, merchant/customer (p95) | ≤ 400 ms | 6–22 ms | n/a |
| Admin dashboard page (p95) | ≤ 800 ms | 243–454 ms (platform-wide aggregates over 2M rows) | n/a |
| Credit / payment POST (p95) | ≤ 500 ms | 58–78 ms | 120–170 / ≈ 480 / ≈ 890–960 ms |
| Customer search (p95) | ≤ 300 ms | 6.6–10.7 ms | 47 / 233 / 578 ms |
| Account ledger page (p95) | ≤ 300 ms | n/a | 95 / 328 / 721 ms |
| Shop summary (p95) | ≤ 300 ms | n/a | 114 / 441 / 956 ms |
| Sync batch of 5 operations (p95) | ≤ 2 s | 134 ms (single user) | 491 ms / 2.1 s / 4.2 s |
| Organization report, 300 shops, under load | ≤ 1 s | n/a | **2.3–2.9 s: over budget** (P2) |
| Admin search (p95) | ≤ 300 ms | 31–35 ms | n/a |

The in-process numbers include queueing: one Node process saturates at about 115–200 requests per second of this mix (CAPACITY_PLAN.md), and beyond that, latency grows linearly with concurrency.

## Database (EXPLAIN ANALYZE at 2M rows)

| Query | TARGET | MEASURED |
|---|---|---|
| Account ledger page (50) | ≤ 5 ms | 0.06 ms (index scan backward `ledger_account_seq_uq`) |
| Shop recent ledger (50) | ≤ 5 ms | 0.09 ms (`ledger_shop_created_idx`) |
| Customer search in a shop | ≤ 10 ms | 0.06–0.07 ms (shop index then filter) |
| Shop outstanding total | ≤ 5 ms | 0.12 ms (index-only scan) |
| Organization outstanding, 300 shops | ≤ 100 ms | 35.8 ms |
| Audit lookup by reference | ≤ 10 ms | 0.09 ms (bitmap OR over the new expression indexes and `audit_entity_idx`) |
| Event dispatch queue scan (100, `FOR UPDATE SKIP LOCKED`) | ≤ 5 ms | 26.6 ms (sort of a 25k backlog) before → **0.32 ms** after the new partial index `events_dispatch_queue_idx` (13,426-event backlog) |
| Integrity full run (2M rows) | ≤ 60 s | 8.8 s (load DB), 14.5 s (restored DB) |
| Integrity incremental (15 min of activity) | ≤ 10 s | 1.3 s |

## Regression protection (§74)

| What | How | Threshold |
|---|---|---|
| Bundle growth | CI `node scripts/check-bundle.mjs` after `next build` | ≤ 380 KB total client JS gzip; largest chunk ≤ 75 KB |
| Query / latency regression | Nightly CI job runs `tests/phase16/pg.load.test.ts` on PostgreSQL 16 and uploads `phase16-postgres.json` | Compare with the previous artifact; investigate > 25% p95 regression (manual today) |
| Financial correctness under load | Same nightly job: the same-account, idempotency, reversal and cross-tenant tests fail the build | Exact |
| Build time, test time | CI job timings | Investigate a > 50% increase |
| Memory | NOT MEASURED (no process memory sampling yet) | — |
