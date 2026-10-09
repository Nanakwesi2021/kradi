# KREDI MOROCCO — PHASE 27: SERVICE LEVEL INDICATORS (SLIs) & OBJECTIVES (SLOs)

**Target Market:** Morocco  
**Execution Platform:** Antigravity  
**Document Identifier:** `PHASE_27_SLO_SLI_DEFINITIONS.md`  

---

## 1. Executive Summary & SLO Framework

This document establishes the quantitative Service Level Indicators (SLIs) and Service Level Objectives (SLOs) for KREDI Morocco. In accordance with operational reliability engineering principles:
1. **Financial Correctness Over Uptime:** An availability outage is preferable to an undetected ledger corruption.
2. **User-Centric Latency:** Latency SLIs are measured from the merchant POS perspective to ensure friction-free in-store checkout.
3. **No Fabricated History:** Proposed SLO targets are clearly distinguished from current test-environment measurements.

---

## 2. Core Service Level Indicators & Objectives Matrix

| Service Domain | Indicator (SLI) Definition | Measurement Source | Window | Exclusions | Proposed Objective (SLO) | Alert Threshold | Owner | Remediation Procedure |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **API Availability** | Successful responses (`HTTP < 500`) / Total requests | Ingress logs / Cloudflare telemetry | Rolling 30 days | Planned maintenance (< 15 mins/mo) | **$\ge 99.90\%$** | Error rate $> 1.0\%$ over 5 mins | SRE Lead | Rolling restart; check DB connection pools; rollback bad commit. |
| **Merchant Latency** | Time from request receipt to final byte sent on `/api/m/*` | In-memory `routeStats` / APM | 5-minute sliding window | File upload endpoints (> 2MB) | **p95 $\le 350\text{ ms}$**<br>**p99 $\le 750\text{ ms}$** | p95 $> 500\text{ ms}$ over 10 mins | Backend Lead | Inspect database lock contention; optimize slow SQL queries. |
| **POS Checkout Latency** | Time to execute complete sale & ledger post | `routeLabel('/api/m/commerce/sales')` | 5-minute sliding window | Offline bulk sync | **p95 $\le 250\text{ ms}$**<br>**p99 $\le 500\text{ ms}$** | p95 $> 400\text{ ms}$ over 5 mins | Core Lead | Inspect ledger lock duration; verify single-statement execution. |
| **Authentication Reliability** | Successful OTP verifications / Total valid OTP attempts | `src/server/auth/service.ts` audits | 1-hour rolling | Client invalid code entries | **$\ge 98.0\%$** | Failure rate $> 10\%$ over 15 mins | Security Lead | Inspect SMS delivery reports; verify Infobip account balance. |
| **Database Connectivity** | Successful `SELECT 1` pings / Total health check probes | `/api/health/ready` probe | 5-minute window | None | **$100.0\%$** | Single timeout $> 5\text{ s}$ | DBA Lead | Inspect connection pool exhaustion; failover to standby if down. |
| **Database Query Latency** | Elapsed execution time of core relational transactions | PostgreSQL `pg_stat_statements` | 1-hour window | Full table migration scripts | **p95 $\le 25\text{ ms}$**<br>**p99 $\le 80\text{ ms}$** | p95 $> 50\text{ ms}$ over 15 mins | DBA Lead | Review missing indexes; vacuum bloat; kill long transactions. |
| **Internal Jobs Success** | Successful job runs / Total scheduled executions | `job_runs` table where `status = 'succeeded'` | 24-hour window | Intentionally skipped concurrent runs | **$\ge 99.5\%$** | 2 consecutive job failures | SRE Lead | Inspect `job_runs.error`; restart worker; trigger manual run. |
| **Job Schedule Stalling** | Elapsed time since last successful run of each job | `jobHealth()` query in `runner.ts` | Continuous gauge | None | **$\le 3 \times \text{interval}$** | Elapsed $> 3 \times \text{interval}$ | SRE Lead | Clear stuck lock; restart external cron caller; check secret. |
| **Outbound Webhooks Delay**| Time from domain event creation to successful HTTP push | `deliveryStats` query in `engine.ts` | 1-hour rolling | Endpoints marked `failing` | **p95 $\le 5.0\text{ s}$** | Overdue webhooks $\ge 25$ | Platform Lead | Scale worker concurrency; inspect partner circuit breakers. |
| **SMS OTP Delivery** | Verified delivered SMS / Total dispatched OTP messages | Infobip DLR callbacks & status API | 1-hour rolling | Invalid phone numbers | **$\ge 95.0\%$** | Delivery rate $< 90\%$ over 30 mins | Ops Lead | Check Infobip routing status; contact telco aggregator. |
| **Payment Verification** | Time from Payzone webhook to internal ledger post | Webhook handler duration in `payments.ts` | 5-minute window | Invalid signature rejections | **p95 $\le 2.0\text{ s}$**<br>**p99 $\le 5.0\text{ s}$** | Webhook processing $> 5\text{ s}$ | Payments Lead | Inspect database row-level lock on customer account; scale pool. |
| **Financial Integrity** | Number of ledger discrepancies reported | `runIntegrityChecks()` | Continuous (every 15 mins) | None | **Exactly 0** | **$\ge 1$ violation detected** | Financial Lead | **Immediate Sev-1 page.** Freeze account; execute runbook. |
| **Reconciliation Timing** | Elapsed time to complete daily reconciliation | `financial_reconciliation_runs` | Daily at 04:00 UTC | Bank settlement delays | **$\le 15\text{ minutes}$** | Incomplete by 06:00 UTC | Finance Lead | Manually download settlement batch; run reconciliation CLI. |
| **Backup Completion** | Elapsed time to create encrypted daily snapshot | Cloud provider snapshot telemetry | Daily at 02:00 UTC | None | **$\le 30\text{ minutes}$** | Snapshot missing by 03:00 UTC | DBA Lead | Re-trigger manual snapshot; verify storage quota and IAM keys. |
| **Disaster Recovery Drill** | Financial fingerprint match & integrity test pass | `scripts/dr-drill.sh` drill | Weekly automated | None | **$100\%$ match** | $\Delta > 0$ or test failure | SRE Lead | Investigate WAL replay discrepancy; review backup corruption. |

---

## 3. Error Budget & Burn Rate Policy

### 3.1 Availability Error Budget
For a target availability of **99.90%**:
- **Monthly Error Budget:** 43.2 minutes of downtime per 30-day period.
- **Weekly Error Budget:** 10.1 minutes of downtime per 7-day period.

### 3.2 Burn Rate Alerting Rules
- **14.4x Burn Rate (P1 Alert / Immediate Page):**
  - Consumes 2% of monthly error budget in 1 hour (equivalent to ~1% error rate over 1 hour).
  - PagerDuty pages the Primary On-Call Engineer immediately.
- **6.0x Burn Rate (P2 Alert / High Urgency):**
  - Consumes 5% of monthly error budget in 6 hours.
  - Slack alert dispatched to `#ops-reliability`.
- **1.0x Burn Rate (P3 Ticket / Normal):**
  - Consumes 100% of error budget over 30 days.
  - Reviewed in weekly reliability review.

---

## 4. Empirical Test Measurements (Test Environment Baseline)

During automated test harness execution in Phase 26 and Phase 27:
- **Liveness probe latency:** $\le 2\text{ ms}$ (passed).
- **Readiness probe database query latency:** $4\text{ to }7\text{ ms}$ (passed).
- **Integrity monitor execution time (16 checks):** $120\text{ ms}$ across test dataset (passed).
- **Financial ledger violations:** **0** (passed).
- **Backup restoration drill time:** $1\text{ s}$ dump, $1\text{ s}$ restore, $140\text{ ms}$ integrity test (passed).
- **Dead-letter recovery:** 100% retry success (passed).
