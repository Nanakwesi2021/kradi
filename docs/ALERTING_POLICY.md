# Alerting policy (Phase 16 §56)

**Principles:**
- Page only for user-visible impact or a financial-integrity risk. Everything else is a ticket.
- Every alert has an owner, a severity, a runbook and an expected response.
- Alerts that fire without action twice in a month are tuned or deleted (alert-fatigue review, monthly).

> **Status: specified, not wired.** Every signal below exists (log event, health field or SQL), but there is no alert router (PagerDuty/Opsgenie/Grafana), no metrics store and **no named on-call people**. Until these exist, KREDI has no production alerting: a Phase 16 NO-GO item.

## Severities

| Sev | Meaning | Response | Channel |
|---|---|---|---|
| P1 | Money at risk, or the platform is down for many merchants | Acknowledge within 5 min, 24/7 | Page |
| P2 | A major function is degraded (payments, sync, notifications), or the budget is burning fast | Acknowledge within 30 min during business hours (08–22 Africa/Casablanca), else next morning | Page (business hours) |
| P3 | Degradation with a workaround; capacity trend | Next business day | Ticket |
| P4 | Hygiene | Weekly review | Ticket |

## Alerts

| Alert | Signal (source) | Condition | Sev | Owner | Runbook |
|---|---|---|---|---|---|
| Integrity violation (critical) | log `integrity.violation` with `severity=critical`; health `integrity` CRITICAL | any new | **P1** | Financial operations + on-call engineer | DATABASE_RUNBOOK §Ledger mismatch |
| Integrity violation (high) | same, `severity=high` | any new | P2 | Financial operations | PAYMENT_RUNBOOK / SYNC_RUNBOOK |
| API unavailable | readiness probe from 2 locations | 2 consecutive failures from both (≥ 2 min) | **P1** | On-call | PRODUCTION_RUNBOOK §Outage |
| Availability budget burn | 5xx ratio (metrics backend) | 14.4× over 1 h and 5 min | P1 | On-call | ERROR_BUDGET_POLICY |
| Availability budget burn (slow) | same | 6× over 6 h and 30 min | P2 | On-call | same |
| Money-route latency | p95 of credit/payment/sync routes | > 1.5 s for 15 min | P2 | On-call | PRODUCTION_RUNBOOK §Latency |
| Database down / readiness `database: fail` | readiness | any instance for 2 min | **P1** | On-call | DATABASE_RUNBOOK §Outage |
| DB connections saturated | `pg_stat_activity` count / max_connections | > 85% for 10 min | P2 | On-call | DATABASE_RUNBOOK §Connections |
| Long transaction / lock wait | `pg_stat_activity` xact age > 60 s, or lock waits > 30 s | any | P2 | On-call | DATABASE_RUNBOOK §Locks |
| Disk / storage | DB storage used | > 80% (P2), > 90% (P1) | P2/P1 | Platform owner | DATABASE_RUNBOOK §Storage |
| Backup missing | last successful backup or PITR WAL archive | > 26 h / > 15 min lag | P1 | Platform owner | DATABASE_RUNBOOK §Backup |
| Scheduler stopped | health `jobs` CRITICAL (notifications or integrity without success in 3 intervals) | any | P2 | On-call | QUEUE_RUNBOOK §Scheduler |
| Event dispatch dead letter | log `event.dispatch_failed` with `deadLetter=true` | any | P2 | On-call | QUEUE_RUNBOOK §Poison event |
| Domain events backlog | unpublished events older than 10 min | ≥ 100 (P2), > 0 for 30 min (P3) | P2/P3 | On-call | QUEUE_RUNBOOK |
| Notification backlog / failure | health `notifications` | WARNING 30 min (P3), CRITICAL (P2) | P2/P3 | On-call | NOTIFICATION_RUNBOOK |
| Provider circuit open | log `circuit.opened` (payments/notify/ai) | payments: any (P2); notify: > 15 min (P3); ai: P4 | P2–P4 | On-call | PAYMENT_RUNBOOK / NOTIFICATION_RUNBOOK |
| Payments needing review | `payments.ledger_status = 'needs_review'` | any | P2 | Financial operations | PAYMENT_RUNBOOK §Needs review |
| Payment failure ratio | health `payments` | > 30% of ≥ 10 terminal in 1 h | P2 | On-call | PAYMENT_RUNBOOK |
| Webhook dead letters | health `webhooks.dead` growth | > 50 new in 1 h (P3) | P3 | On-call | WEBHOOK_RUNBOOK |
| Sync stuck devices | health `sync` CRITICAL (old pending work) | any for 1 h | P2 | Support + on-call | SYNC_RUNBOOK |
| Security: auth failures spike | `auth.login_failed`, OTP rate-limit hits | > 5× baseline in 15 min | P2 | Security owner | INCIDENT_RESPONSE.md |
| Security: privileged action | `audit_logs` admin approvals, step-ups, corrections | any outside business hours | P3 | Security owner | PRIVILEGED_ACCESS.md |
| API key abuse | 429 on `k:*` buckets, 401 with `reason=api_key` | > 100 / 15 min per key | P3 | On-call | WEBHOOK_RUNBOOK §API keys |
| Capacity: throughput | requests per instance vs the measured saturation point (CAPACITY_PLAN) | > 60% for 1 h | P3 | Engineering lead | CAPACITY_PLAN |
| Cost spike | daily SMS/AI/compute spend | > 2× the 7-day average | P3 | Finance + engineering lead | COST_OBSERVABILITY |
| Certificate expiry | TLS cert days left | < 14 days | P3 | Platform owner | PRODUCTION_RUNBOOK |
| **Intelligence (Phase 18)** | | | | | |
| Model drift | log `intelligence.drift` | any material (PSI ≥ 0.25) on an ACTIVE version | P3 (P2 if merchant-facing) | Platform owner | INTELLIGENCE_OPERATIONS_RUNBOOK |
| Data quality unusable | log `intelligence.data_quality_unusable` | any | **P1** (should be impossible: DB constraints) | On-call | DATABASE_RUNBOOK §Ledger mismatch |
| Outcomes backlog | Model health "waiting for an outcome" | growing 3 days in a row | P3 | Platform owner | INTELLIGENCE_OPERATIONS_RUNBOOK |
| **Finance (Phase 17, only once `finance_infrastructure` is on)** | | | | | |
| Reconciliation exception (critical) | log `finance.reconciliation_exception` with `severity=critical` | any new | **P1** | Financial operations + on-call | RECONCILIATION_RUNBOOK |
| Reconciliation exception (high) | same, `severity=high` | any new | P2 | Financial operations | RECONCILIATION_RUNBOOK |
| Daily reconciliation missing | no `financial_reconciliation_runs` row for yesterday per provider by 06:00 | any | P2 | Financial operations | RECONCILIATION_RUNBOOK §Daily |
| Finance job stopped | health `jobs`: `finance` without success in 3 intervals (45 min) | any | P2 | On-call | QUEUE_RUNBOOK §Scheduler |
| Journal unbalanced | integrity `journal_unbalanced` | any | **P1** | On-call + finance lead | FINANCIAL_INTEGRITY.md |
| Refund without reversal / state mismatch | integrity `refund_without_reversal`, `refund_state_mismatch` | any | P2 | Financial operations | FINANCIAL_OPERATIONS_RUNBOOK |
| Approval stuck executing | integrity `approval_stuck_executing` | any | P2 | On-call | SETTLEMENT_RUNBOOK |
| Manual adjustment volume | anomaly `adjustment_volume` | ≥ 3 / 24 h | P3 | Finance lead | FINANCIAL_RISK_ENGINE |
| Refund burst | anomaly `refund_burst` | ≥ 3 / shop / 24 h | P3 | Financial operations | FINANCIAL_RISK_ENGINE |

## Routing

Owners are roles: on-call engineer, financial operations, platform owner, security owner, engineering lead. A role with nobody assigned is an alert that nobody receives. **Assigning people is a launch prerequisite** (ON_CALL_RUNBOOK.md).
