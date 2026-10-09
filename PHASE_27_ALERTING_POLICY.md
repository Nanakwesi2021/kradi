# KREDI MOROCCO — PHASE 27: PRODUCTION ALERTING & ESCALATION POLICY

**Target Market:** Morocco  
**Execution Platform:** Antigravity  
**Document Identifier:** `PHASE_27_ALERTING_POLICY.md`  

---

## 1. Executive Summary & Alerting Philosophy

Alert fatigue is a primary root cause of major operational incidents. When non-actionable warnings awaken on-call engineers, real critical failures are ignored. KREDI enforces three core principles:
1. **Actionable Alerts Only:** Every alert must represent an actionable anomaly with an executable runbook. If an alert requires no human action, it must be demoted to a metric or dashboard indicator.
2. **Strict Escalation SLAs:** Strict acknowledgment and resolution timeframes based on severity.
3. **Automated Deduplication:** Multiple alerts stemming from a single underlying failure (e.g. database down causing API 500s and job failures) are grouped under the primary incident root.

---

## 2. Severity Classification Matrix

| Severity Level | Definition & Criteria | Target Response (Ack) | Target Resolution | Primary Channel | Escalation Path |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **SEV-1 (Critical)** | Confirmed financial corruption, cross-tenant leak, database down, widespread customer checkout outage. | **$\le 5\text{ minutes}$** | **$\le 30\text{ minutes}$** | PagerDuty (Phone Call + Push) | Primary On-Call $\rightarrow$ Secondary SRE $\rightarrow$ Head of Engineering |
| **SEV-2 (High)** | Payment gateway verification degraded, sustained high DB latency, critical queue backlog ($> 50$), SMS delivery failure $> 10\%$. | **$\le 15\text{ minutes}$** | **$\le 2\text{ hours}$** | Slack (`#ops-alerts`) + SMS | Primary On-Call $\rightarrow$ Domain Lead Engineer |
| **SEV-3 (Moderate)** | Non-critical background job failure, elevated client 4xx rate, webhook delivery delays, minor stock warning. | **$\le 1\text{ hour}$** (Business hours) | **$\le 24\text{ hours}$** | Slack (`#ops-warnings`) | Triage during daily standup; Engineering Ticket |
| **SEV-4 (Informational)** | Maintenance notifications, daily reconciliation summaries, new merchant sign-up milestones. | No Ack Required | N/A | Slack (`#ops-feed`) / Email | Logged for operational awareness only |

---

## 3. Catalog of Production Operational Alerts

| Alert Key | Severity | Trigger Condition | Notification Channel | Responsible Owner | Investigation & Runbook Reference |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`ledger_integrity_violation`** | **SEV-1** | `newFindings > 0` in `runIntegrityChecks()` | PagerDuty + SMS | Financial Systems Lead | `PHASE_27_FINANCIAL_INTEGRITY_MONITORING.md` §2. Lock affected customer account. |
| **`database_outage`** | **SEV-1** | `/api/health/ready` returns 503 on all nodes $> 30\text{ s}$ | PagerDuty | Lead Database Architect | `PHASE_27_DATABASE_MONITORING.md` §3. Inspect RDS failover; restart pools. |
| **`cross_tenant_access_attempt`** | **SEV-1** | `audit.auth_denied` with cross-shop ID mismatch | PagerDuty | Head of Security | `PHASE_27_SECURITY_MONITORING.md` §2. Invalidate actor session; lock IP. |
| **`payment_reconciliation_mismatch`** | **SEV-1** | Mismatch detected between bank settlement & internal payments | PagerDuty | Finance Operations Lead | `PHASE_27_FINANCIAL_INTEGRITY_MONITORING.md` §3. Freeze payout release. |
| **`payment_failure_spike`** | **SEV-2** | $> 30\%$ failure rate on terminal payments in last hour | Slack `#ops-alerts` | Payments Lead | `PHASE_27_EXTERNAL_PROVIDER_MONITORING.md` §3. Inspect Payzone API status. |
| **`db_connection_pool_saturation`** | **SEV-2** | Active pool utilization $> 80\%$ for $> 5\text{ mins}$ | Slack `#ops-alerts` | SRE Lead | `PHASE_27_DATABASE_MONITORING.md` §4. Inspect slow queries; scale pool. |
| **`sms_gateway_outage`** | **SEV-2** | $\ge 5$ failures and 0 successful SMS in last 1 hour | Slack `#ops-alerts` | Operations Lead | `PHASE_27_EXTERNAL_PROVIDER_MONITORING.md` §2. Fail over SMS channel. |
| **`stuck_background_job`** | **SEV-2** | Job runtime $> \text{timeoutMs}$ OR stale $> 3\times\text{interval}$ | Slack `#ops-alerts` | SRE Lead | `PHASE_27_QUEUE_OPERATIONS.md` §5. Reap stalled lock; trigger manual run. |
| **`dead_letter_queue_spike`** | **SEV-3** | $\ge 5$ outbound deliveries transitioning to `dead` | Slack `#ops-warnings` | Developer Platform Lead | `PHASE_27_QUEUE_OPERATIONS.md` §4. Inspect partner host; execute replay. |
| **`storage_quota_warning`** | **SEV-3** | Cloudflare R2 bucket storage $> 80\%$ monthly budget | Slack `#ops-warnings` | Infrastructure Lead | `PHASE_26_OBJECT_STORAGE.md`. Review data retention and purge rules. |

---

## 4. Anti-Fatigue & Noise Suppression Rules

1. **Sliding-Window Dampening:** Transient client network glitches (e.g. one card decline or a single failed webhook) do not trigger pages. Thresholds require sustained failure rates (e.g. $\ge 10$ terminal attempts with $> 30\%$ failures).
2. **Alert Grouping:** All alerts sharing the same `traceId` or originating from a known upstream database outage are automatically grouped under a single master incident ticket.
3. **Flapping Prevention:** Once an alert transitions to resolved, the trigger must remain clear for at least 15 consecutive minutes before the alert state can close. If it fires again within 15 minutes, it is treated as a continuation of the initial incident.
4. **Maintenance Windows:** During scheduled maintenance windows (02:00–03:00 UTC), non-critical alerts are suppressed, and external synthetic monitors are placed into maintenance mode.

---

## 5. Escalation Timelines & On-Call Rotation

```mermaid
sequenceDiagram
    participant Monitor as Telemetry Engine
    participant Pager as PagerDuty
    participant Primary as Primary On-Call (SRE)
    participant Secondary as Secondary On-Call (Lead)
    participant Head as Head of Engineering

    Monitor->>Pager: Trigger SEV-1 Alert
    Pager->>Primary: Push Notification + Phone Call
    Note over Primary: 5-Minute Ack Window
    alt Primary Acknowledges
        Primary->>Pager: Acknowledge Incident
        Note over Primary: Begins Incident Response Runbook
    else Primary Fails to Acknowledge (5 mins)
        Pager->>Secondary: Escalate to Secondary On-Call
        alt Secondary Acknowledges
            Secondary->>Pager: Acknowledge Incident
        else Secondary Fails to Acknowledge (10 mins)
            Pager->>Head: Escalate to Head of Engineering
        end
    end
```
