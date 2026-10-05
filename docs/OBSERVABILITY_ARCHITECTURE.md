# Observability architecture (Phase 16 §7–§10, §72)

The application emits everything a backend needs. **No backend exists yet:** no log shipping, no metrics store, no tracing store, no error tracker, no alert router. Each section below separates what is **built and tested** from what is **to be connected**.

## 1. Identifiers

| Id | Where it is born | Where it travels | Test |
|---|---|---|---|
| `request_id` (UUID) | Every API request (`route()`); every job run | Response `X-Request-Id`, error body, every log line, `audit_logs.request_id`, `domain_events.correlation_id` | reliability.test.ts › tracing |
| `trace_id` (W3C, 32 hex) | Incoming `traceparent` is continued; otherwise a new trace starts | Response `X-Trace-Id` + `traceparent`, every log line, `domain_events.trace_id`, `webhook_deliveries.trace_id`, outbound webhook `traceparent`, `job_runs.trace_id` | same |
| `span_id` | Per request / per job | log lines, `traceparent` | same |
| `actor_id`, `shop_id`, `organization_id` | Added to the context after authentication | every subsequent log line of the request | same |

The context is an `AsyncLocalStorage` (`src/server/observability/context.ts`), so call sites never pass ids by hand.

## 2. Structured logs

- **Format.** One JSON object per line on stdout (info) or stderr (warn/error). Every line has `ts`, `level`, `event`, and the context fields above. API lines add `method`, `path`, `status`, `ms`, `errorCode`, `apiKeyId`, `reference` and `txStatus` (money).
- **Redaction.** Keys matching `password|otp|code|token|secret|authorization|cookie|card|cvv|api_key|key_hash|signature` are replaced by `[REDACTED]` at any depth, so OTPs, session tokens, API keys, webhook secrets and signatures cannot reach a log line. Tested in reliability.test.ts › log redaction.
- **Errors.** The stack stays server-side; clients get a code and a translated sentence.
- **Audited events.** Authentication, API requests, ledger operations (reference and status), payments, notifications, webhooks (`webhook.dead_letter`), sync, jobs (`job.succeeded/failed/skipped`), integrity (`integrity.violation`), circuits (`circuit.opened/closed`), admin actions (also in `audit_logs`, immutable).
- **Fixed in Phase 16.** API error lines used the key `code`, which the redactor swallowed, so every 4xx line had lost its error code. It is now `errorCode`.

**To connect:** ship stdout/stderr to a log store (Loki, CloudWatch, Datadog…) with 30-day hot retention, then build alerts on the `event` field (ALERTING_POLICY.md).

## 3. Metrics

Built today: process-local counters and a 5,000-request rolling window per instance (`src/server/metrics.ts`):
- API request and 5xx counts, p50/p95/p99 latency, and **per-route** p50/p95/p99 with bounded labels (ids replaced by `:id`);
- counters for outbound webhooks (delivered, failed, dead), circuit-open rejections, and payment webhooks (duplicate, rejected).

Database-derived signals are computed on demand by the deep health check: queue backlogs, oldest pending items, dead letters, job freshness, open integrity findings, sync devices with old pending work, and payment failure rates.

Limitation: process-local values reset on restart and are per instance. For SLO computation they must be exported:
- **To connect:** an OpenTelemetry or Prometheus exporter fed from the same calls (`recordRequest`, `inc`). The label set is already bounded.

## 4. Traces

Trace context propagates in and out (HTTP headers, events, webhooks, jobs). Spans are not exported anywhere.
- **To connect:** an OpenTelemetry SDK with an OTLP exporter. The ids already in the logs make log-based trace reconstruction possible meanwhile.

## 5. Health checks (§9–§10)

| Endpoint | Purpose | Touches | Side effects |
|---|---|---|---|
| `GET /api/health/live` (and `/api/health`) | Liveness: restart the process if this fails | Nothing | None |
| `GET /api/health/ready` (and `/api/health?ready=1`) | Readiness: send traffic? | DB `select 1` (2 s timeout); schema version ≥ the build's journal | None |
| `GET /api/admin/health` | Deep health per service: HEALTHY / DEGRADED / WARNING / CRITICAL / NOT_CONFIGURED | DB, payments, notifications, sync, queues, **webhooks, jobs, integrity, providers (circuits)** | None (reads only) |
| `GET /api/admin/reliability` | SLIs + per-route latency, webhooks, integrity, jobs, circuits in one read | Same | None |
| `GET /api/status` | Public status: service names and states from declared incidents | incidents | None |

Readiness never depends on SMS, payments or AI: their outage degrades features, not instances (tested). An unconfigured provider shows NOT_CONFIGURED, never HEALTHY.

## 6. Synthetic checks (§55)

Not built as a running service; it needs a scheduler and a staging tenant. Designed checks, each using a dedicated synthetic shop flagged in the pilot cohort and **never real customer data**:

| Check | Steps | Interval |
|---|---|---|
| Merchant credit | OTP via dev-outbox in staging only → `/api/accounts/:id/credit` (synthetic account) → ledger read-back | 5 min (staging) |
| Merchant payment | same with `/payment` | 5 min (staging) |
| Customer balance | customer session → `/api/me/accounts` | 5 min |
| Payment end-to-end | sandbox provider → signed webhook → payment `succeeded` + ledger posted | 15 min (staging only; sandbox refused in production) |
| Sync | `/api/sync` with a 2-operation batch, then replay → `replayed` | 15 min |
| Production (read-only) | `/api/health/ready`, `/api/status`, the login page | 1 min from 2 regions |

## 7. Dashboards (§72)

Data sources exist; the dashboards are specified here because there is no dashboard tool.

| Dashboard | Panels | Source |
|---|---|---|
| Executive | availability (ready probe), active merchants (BI), transaction volume, API error rate, payment success, sync health | probes, `/api/admin/dashboard`, deep health |
| Engineering | per-route p50/p95/p99, 5xx, DB ping, pool waits (to add), queue depths, job freshness, circuits | `/api/admin/reliability` |
| Financial operations | open integrity findings by severity, reconciliation runs, payments `needs_review`, duplicate/replayed operations, webhook dead letters | integrity, reconciliation, payments |
| Security | `auth.login_failed`, `authz.denied`, admin step-ups, API key 401/403/429, rate-limit hits | `audit_logs`, `/api/admin/security`, logs |

## 8. Circuit state

Circuit-breaker state (`src/server/resilience/breaker.ts`) is per process on purpose: each instance protects its own sockets. The deep health check shows the state of the instance that answered. In a fleet, read it from the metrics backend once exported.
