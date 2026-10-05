# Current production architecture (Phase 16 audit, 2026-10-05)

Audited from the repository at version 0.16.0, not from earlier phase documents. The most important finding comes first:

> **No production environment exists.** There is no deployed instance, no hosting provider configuration, no CDN, no CI/CD pipeline, no monitoring backend, no alert routing and no on-call rota. Everything below describes the *application* as built and as it would run on a host. Where a box says *NOT PRESENT*, nothing in the repository provides it.

## Request path (actual)

```text
Browser / phone (PWA)
  │  service worker: caches /_next/static/* and the data-free /offline page only
  │  IndexedDB: offline operation queue + 7-day customer cache (per device)
  ↓  HTTPS
[ CDN / edge ]                  NOT PRESENT (no provider configured; Next serves static assets itself)
  ↓
Next.js 16 server (App Router, Node 20+), one process per instance
  ├─ 70 pages (server components; RSC payloads never cached)
  ├─ 163 API route handlers, all through src/server/api/handler.ts:
  │     request id + W3C trace id → CSRF (same-origin) → auth (session cookie,
  │     or API key on /api/v1 only) → DB-backed rate limit → zod validation →
  │     domain service → JSON envelope; structured log line per request
  ├─ after(): notification + webhook work after the response (never blocks money)
  └─ /api/internal/jobs/{job}: scheduler entry points (Bearer KREDI_CRON_SECRET)
  ↓
Domain services (src/server/domain, org, intelligence, webhooks, integrity)
  ↓  node-postgres pool (KREDI_DB_POOL_MAX, default 10; statement_timeout 15 s)
PostgreSQL 16 (single primary)    ← the only stateful backend
  ├─ ledger_transactions: immutable (triggers), per-account sequence + running balance
  ├─ customer_accounts.balance_minor: cached balance, updated in the same transaction
  ├─ outbox tables used as queues: domain_events, notifications, webhook_deliveries,
  │  payments/payment_attempts, export_jobs, sync_operations
  ├─ rate_limit_counters, job_runs, integrity_findings (Phase 16)
  └─ 71 tables, 16 migrations (drizzle/), applied with scripts/migrate.ts
  ↓
External providers
  ├─ SMS / WhatsApp / email: NOT CONFIGURED in production (dev-outbox in development)
  ├─ Payments: NOT CONFIGURED (sandbox adapter, refused in production)
  ├─ AI model: Anthropic Messages API, optional (flag + ANTHROPIC_API_KEY), classifier only
  └─ Merchant webhook endpoints (outbound, HTTPS, signed)
```

## Component inventory

| Component | Implementation | Status |
|---|---|---|
| Frontend | Next.js 16 App Router, React 19, server components; PWA service worker `public/sw.js` | Built |
| Backend / API | Next.js route handlers, single wrapper `route()` | Built |
| Public API | `/api/v1/*` with per-shop API keys (scopes), Phase 14 rebuilt in Phase 16 | Built |
| Database | PostgreSQL 16 in production (`DATABASE_URL`); PGlite for development and tests | Verified on PG 16.15 (Phase 16) |
| Cache | None. No Redis/memcached; no application cache of financial or authorization data | By design (CACHE_STRATEGY.md) |
| Queue | PostgreSQL outbox tables claimed with `FOR UPDATE SKIP LOCKED` + leases | Built (QUEUE_ARCHITECTURE.md) |
| Workers | No separate worker process. Work runs (a) in `after()` following a write, (b) when the scheduler calls `/api/internal/jobs/*` | Built; **scheduler NOT PRESENT** |
| Event bus | `domain_events` outbox (versioned, correlation id), dispatched to notifications + webhooks | Built |
| Object storage | None. Exports are generated and served from the database rows; receipts rendered on demand | Not needed yet |
| CDN | NOT PRESENT | Gap |
| Authentication | Phone OTP → server-side session (`sessions`), HttpOnly SameSite=Lax cookie; admin step-up | Built |
| Payments | Provider-agnostic adapter + reconciliation; only the sandbox exists | NOT CONFIGURED |
| Notifications | Outbox + channel adapters (SMS; WhatsApp/email/push adapters NOT CONFIGURED) | Built; provider missing |
| Offline sync | IndexedDB queue → `POST /api/sync` (batches of 25, idempotent by operation id) | Built |
| Webhooks (out) | `webhook_deliveries` queue, signed, SSRF-guarded | Built (Phase 16) |
| Billing | Plans + subscriptions assigned by finance admin; **payment collection not built** | Partial |
| Analytics | `product_events` table + SQL reports in the same database | Built (no separate store) |
| AI | Optional classifier behind flag, budget and circuit breaker | Built, optional |
| Logging | One JSON line per event to stdout/stderr with request/trace/actor/shop ids | Built; **no log shipping** |
| Metrics | Process-local counters and latency windows (reset on restart), shown on admin health | Built; **no metrics backend** |
| Tracing | W3C `traceparent` accepted/emitted; ids in logs, events, webhooks | Built; **no tracing backend** |
| Error tracking | Hook point in `log.ts`; no Sentry or similar | NOT PRESENT |
| Health | `/api/health/live`, `/api/health/ready`, admin deep health `/api/admin/reliability` | Built |
| Deployment | `next build` / `next start`; no Dockerfile, no platform config | NOT PRESENT |
| CI/CD | No pipeline in the repository | NOT PRESENT |
| Backup / DR | Procedures in docs/DISASTER_RECOVERY.md; drill script `scripts/dr-drill.sh` (Phase 16) | Drilled locally only |

## Process model and its consequences

- **Stateless instances.** Sessions, rate limits, job locks, queues and idempotency all live in PostgreSQL, so several instances can run behind a load balancer without sticky sessions. The circuit-breaker state and the latency metrics are per process by design (CIRCUIT and METRICS sections of OBSERVABILITY_ARCHITECTURE.md).
- **One database primary is the single point of failure** for everything that matters. That is deliberate: one authority for the ledger, no split brain (DATABASE_SCALE_PLAN.md §Multi-region).
- **Background work needs an external scheduler** (cron, platform scheduler or a small sidecar) calling `/api/internal/jobs/{notifications,webhooks,integrity,intelligence,maintenance}`. Without it, notifications still go out after writes (`after()`), but retries, payment expiry, webhook retries, integrity monitoring and purges do not run. The jobs health signal turns NOT_CONFIGURED/CRITICAL in that case.

## What changed in Phase 16

Rebuilt from Phase 14 (which had broken the test suite): migration 0014 rewritten additively; API keys bound to one shop and accepted only on `/api/v1` with scopes; webhooks signed with their own sealed secret, SSRF-guarded, delivered outside transactions with leases, dead letters and replay. Added: tracing context, DB-backed rate limits, circuit breakers and timeouts on every provider, job runner with `job_runs`, integrity monitor, liveness/readiness, hardened DB pool, reviewed migration runner, expression indexes for audit lookups. Details in PHASE_16_SCALE_READINESS_REPORT.md.
