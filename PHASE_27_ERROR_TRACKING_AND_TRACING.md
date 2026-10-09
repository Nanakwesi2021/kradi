# KREDI MOROCCO — PHASE 27: ERROR TRACKING & DISTRIBUTED TRACING

**Target Market:** Morocco  
**Execution Platform:** Antigravity  
**Document Identifier:** `PHASE_27_ERROR_TRACKING_AND_TRACING.md`  

---

## 1. Executive Summary & Architecture

Error tracking and distributed tracing provide end-to-end visibility into KREDI's distributed request lifecycle. By pairing W3C Trace Context standards with centralized exception tracking (Sentry via `ERROR_TRACKING_DSN`), operators can correlate a user-reported frontend error directly to database queries, asynchronous outbox dispatches, and third-party payment gateway callbacks without exposing merchant financial records or customer identity data.

---

## 2. Distributed Tracing Architecture (W3C Standard)

KREDI implements the W3C Trace Context Level 1 specification (`traceparent` header).

### 2.1 Trace Propagation Anatomy

```text
Incoming HTTP Request (Header: traceparent: 00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01)
     ↓
[Ingress & Context Parser] (src/server/observability/context.ts)
     • traceFromHeader(): Continues incoming traceId, allocates fresh spanId
     • runWithContext(): Binds AsyncLocalStorage<ObsContext>
     ↓
[API Handler & Authorization] (src/server/api/handler.ts)
     • Logs: request_start with traceId & spanId
     • Enforces CSRF & Session validity
     ↓
[Domain Service Execution] (e.g. src/server/domain/ledger.ts)
     • Annotates context with actorId, shopId, organizationId
     ↓
[Database Transaction] (src/server/db/client.ts)
     • Serialized transaction with row-level locks
     • Transaction committed
     ↓
[Transactional Outbox / Domain Event] (src/server/domain/events.ts)
     • Inserts domain_events row storing trace_id & correlation_id
     ↓
[Background Worker] (src/server/jobs/runner.ts / webhooks/engine.ts)
     • Worker claims row with SKIP LOCKED
     • Resumes trace context from domain_events.trace_id
     ↓
[External Provider Push] (e.g. Webhook / Payzone API / Infobip SMS)
     • Injects outbound HTTP header: X-Kredi-Trace-Id / traceparent
```

### 2.2 Trace Context Implementation Details
- **`traceFromHeader(header)`:** Validates regex `^00-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$`. If missing or invalid (e.g. all zeros), generates fresh 16-byte random hex `traceId`.
- **`traceparent(ctx)`:** Formats string `00-${traceId}-${spanId}-01` for outbound HTTP requests.
- **`annotate(fields)`:** Allows handlers to enrich the running trace context with `actorId` and `shopId` once authentication succeeds, ensuring all subsequent log lines carry full tenancy context.

---

## 3. Centralized Exception Tracking (Sentry Integration)

### 3.1 Platform Configuration
When `ERROR_TRACKING_DSN` is configured in the environment:
- **SDK:** `@sentry/node` initialized in production runtime.
- **Environment Separation:** Configured with `environment: process.env.APP_ENV` (`staging` vs `production`).
- **Release Tracking:** Releases tagged with git commit SHA (`release: process.env.GIT_COMMIT_SHA`).
- **Source Maps:** Production builds generate hidden source maps uploaded to Sentry's private artifact registry during CI/CD and deleted from the public web server, preventing source code exposure to end users.

### 3.2 Sensitive Data Scrubbing (`beforeSend` Filter)
To prevent accidental transmission of confidential data to the error tracking service, Sentry's `beforeSend` hook applies KREDI's sanitization protocol:

```typescript
function beforeSend(event: SentryEvent): SentryEvent | null {
  // Strip all HTTP cookies and Authorization headers
  if (event.request?.headers) {
    delete event.request.headers["cookie"];
    delete event.request.headers["authorization"];
    delete event.request.headers["x-kredi-cron-secret"];
  }

  // Strip request body if it contains sensitive keys
  if (event.request?.data) {
    event.request.data = sanitizePayload(event.request.data);
  }

  // Redact customer phone numbers, national IDs, and card numbers
  if (event.breadcrumbs) {
    event.breadcrumbs = event.breadcrumbs.map((b) => sanitizeBreadcrumb(b));
  }

  return event;
}
```

---

## 4. Operational Error Categorization

Exceptions captured by the system are classified into four actionable error categories:

| Category | Diagnostic Examples | Operational Response |
| :--- | :--- | :--- |
| **FATAL / SEV-1** | Database deadlocks, ledger trigger violations, unhandled out-of-memory errors | PagerDuty page; immediate rolling restart or DB failover |
| **UPSTREAM / SEV-2** | Payzone gateway 502/504 errors, Infobip SMS connection timeouts | Trip circuit breaker; notify payment operations; switch to cash-only mode |
| **DEGRADED / SEV-3** | Outbound webhook delivery failures, background export job timeout | Investigate target partner host; queue for administrative retry |
| **EXPECTED / SEV-4** | Client validation errors (HTTP 400), invalid OTP codes, rate limits | Filtered from Sentry alerts; aggregated in Prometheus counters only |

---

## 5. Trace & Log Correlation in Production Incidents

During an active incident, operators can navigate seamlessly from an alert to the exact causal sequence:
1. **From Sentry:** Copy the `traceId` tag attached to the exception.
2. **In Centralized Logs (CloudWatch / Loki):** Search query: `{app="kredi"} | json | traceId = "4bf92f3577b34da6a3ce929d0e0e4736"`.
3. **In Database:** Query `domain_events` or `job_runs` where `trace_id = '4bf92f3577b34da6a3ce929d0e0e4736'`.
4. **Outcome:** The operator sees the entire causal timeline from initial merchant HTTP POST down to the exact SQL failure, with zero guesswork.
