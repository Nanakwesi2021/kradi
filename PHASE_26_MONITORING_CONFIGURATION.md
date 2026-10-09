# KREDI MOROCCO — PHASE 26: MONITORING, OBSERVABILITY & ALERTING CONFIGURATION

**Target Market:** Morocco  
**Execution Platform:** Antigravity / Node.js 20 / PostgreSQL 16  
**Document Identifier:** `PHASE_26_MONITORING_CONFIGURATION.md`  

---

## 1. Executive Summary & Observability Stack

KREDI's production monitoring architecture relies on three foundational pillars:
1. **Structured Telemetry & Context:** Asynchronous, request-scoped context (`AsyncLocalStorage`) following W3C Trace Context specifications (`traceparent`), with single-line JSON logging to standard output.
2. **Proactive Health Probes:** Decoupled Liveness (`/api/health/live`) and Readiness (`/api/health/ready`) endpoints to enable load balancer isolation of failing instances.
3. **Application & Infrastructure Telemetry:** Centralized log aggregation (Grafana Loki / AWS CloudWatch), exception tracking (Sentry via `ERROR_TRACKING_DSN`), and managed PostgreSQL metrics.

---

## 2. Telemetry Invariants & PII Redaction

Strict data confidentiality is enforced at the core logger layer (`src/server/log.ts`).

### 2.1 Sensitive Key Pattern
Any JSON field matching the following pattern is unconditionally redacted to `"[REDACTED]"` before serialization:
```typescript
const SENSITIVE_KEY_RE =
  /^(password|otp|code|token|secret|authorization|cookie|card|cvv|api_?key|key_?hash|signature)/i;
```

### 2.2 Log Envelope Schema
Every log entry emits standard contextual attributes:
```json
{
  "ts": "2026-10-09T21:18:00.123Z",
  "level": "info",
  "event": "transaction_posted",
  "requestId": "req_01h8x9...",
  "traceId": "4bf92f3577b34da6a3ce929d0e0e4736",
  "spanId": "00f067aa0ba902b7",
  "actorId": "usr_99...",
  "shopId": "shp_11...",
  "amount_minor": 15000,
  "currency": "MAD"
}
```
Stack traces are retained server-side only in `level: "error"` events and are never transmitted to client browsers.

---

## 3. Service Level Objectives (SLOs) & Key Indicators (SLIs)

| Service Area | Indicator (SLI) | Target (SLO) | Measurement Window |
| :--- | :--- | :--- | :--- |
| **API Availability** | Successful responses (`HTTP < 500`) / Total requests | $\ge 99.9\%$ uptime | Rolling 30 days |
| **Merchant Latency** | p95 response time on `/api/m/*` endpoints | $\le 350\text{ ms}$ | 5-minute sliding window |
| **Checkout Latency** | p99 response time on POS transactions | $\le 750\text{ ms}$ | 5-minute sliding window |
| **Database Pool** | Active connections / Maximum pool allocation | $\le 70\%$ | 1-minute gauge |
| **Financial Integrity** | Discrepancies reported by `runIntegrityChecks()` | **Exactly 0** | Continuous (every 15 mins) |
| **SMS Delivery** | OTP delivery confirmation from Infobip | $\ge 95.0\%$ delivered | 1-hour window |
| **Payment Webhooks** | Payzone webhook processing latency | $\le 5\text{ seconds}$ | 5-minute window |

---

## 4. Health Probe Integration Matrix

### 4.1 Liveness Probe (`GET /api/health/live`)
- **Invocation:** Every 10 seconds by container runtime / load balancer.
- **Action:** Returns HTTP `200 OK` (`{"status":"ok"}`) instantly.
- **Isolation:** Does not touch the database, cache, or external networks. Verifies that the Node.js event loop is responsive.
- **Failure Threshold:** 3 consecutive timeouts (5s) $\rightarrow$ Container restart (`SIGTERM`).

### 4.2 Readiness Probe (`GET /api/health/ready`)
- **Invocation:** Every 15 seconds by ingress router.
- **Action:** Executes low-overhead database ping (`SELECT 1`) and verifies migration currency against schema journal.
- **Failure Handling:** Returns HTTP `503 Service Unavailable` with details (e.g. `{"database":"unreachable"}`). Ingress temporarily removes container from active traffic routing without killing the container.

---

## 5. Alerting Hierarchy & Escalation Tiers

### 5.1 Tier 1 — Critical (P1) Alerts (Immediate Page / On-Call PagerDuty)

| Alert Trigger | Evaluation Window | Threshold | Automated Response |
| :--- | :--- | :--- | :--- |
| **Database Disconnection** | 30 seconds | `/api/health/ready` returns 503 on 100% of nodes | Ingress halts traffic; PagerDuty alerts on-call SRE |
| **Ledger Integrity Breach** | Immediate | Background integrity job detects `newFindings > 0` | Locks affected account / shop; alerts SRE & Lead Architect |
| **Elevated 5xx Error Rate** | 2 minutes | $> 2.0\%$ of requests returning 5xx | Triggers automatic rollback assessment |
| **Stuck Cron Job** | 10 minutes | Partial unique index timeout on `job_runs(running)` | Automatically reaps dead job; pages on-call |

### 5.2 Tier 2 — Major (P2) Alerts (Slack / Engineering Channel)

| Alert Trigger | Evaluation Window | Threshold | Action |
| :--- | :--- | :--- | :--- |
| **DB Connection Pool Saturation** | 5 minutes | Active connections $> 80\%$ of pool | Investigate slow queries; consider scale up |
| **SMS Gateway Dispatch Errors** | 15 minutes | $> 5.0\%$ OTP failures from SMS provider | Alert on-call; verify provider account balance |
| **Payzone Webhook Backlog** | 5 minutes | $> 25$ pending unconfirmed webhook events | Inspect webhook handler concurrency |
| **Elevated p95 Latency** | 10 minutes | p95 latency $> 500\text{ ms}$ on merchant endpoints | Inspect database lock contention and query plans |

### 5.3 Tier 3 — Minor (P3) Warnings (Daily Operations Dashboard)

| Alert Trigger | Evaluation Window | Threshold | Action |
| :--- | :--- | :--- | :--- |
| **Storage Quota Warning** | Daily | Cloudflare R2 bucket usage $> 80\%$ budget | Review document retention and cleanup |
| **WAF Bot Challenge Spike** | 1 hour | $> 500$ challenges triggered in 1 hour | Inspect Cloudflare WAF analytics for scraping |
| **Dead Session Cleanup Count** | Daily | Cleanup job reaps $> 10,000$ expired sessions | Normal housekeeping verification |

---

## 6. Sentry Exception Tracking Configuration

When `ERROR_TRACKING_DSN` is configured:
1. **Server-Side Integration:** Initializes `@sentry/node` with `tracesSampleRate: 0.1` (10% sampling of HTTP requests in production, 100% of errors).
2. **Before-Send Scrubbing:** Hooks into Sentry's `beforeSend` callback to verify all headers, cookies, and body payloads pass through the KREDI redaction filter before leaving the origin network.
3. **Release Tagging:** Sentry releases tagged with the git commit SHA (`process.env.GIT_COMMIT_SHA`) to trace regressions to specific deployment commits.
