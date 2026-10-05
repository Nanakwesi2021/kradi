# On-call runbook (Phase 16 §57)

> **Prerequisite not met:** no people are on the rota yet and alerts are not routed (ALERTING_POLICY.md). This runbook is ready for the first rota.

## Rota

| | |
|---|---|
| Rota | Primary and secondary on-call engineer; weekly rotation, handover on Monday 10:00 Africa/Casablanca |
| Hours | P1 24/7. P2 08:00–22:00 local time, otherwise next morning |
| Escalation | Primary (5 min) → secondary (10 min) → engineering lead (15 min) → platform owner |
| Who to call | Financial operations for any money finding; security owner for any security event |
| Tools needed | Admin console with an admin account (role `operations_admin` minimum; `platform_owner` for configuration); read-only DB access through the bastion; log store; status page |

## First five minutes (any page)

1. **Acknowledge** the alert. Open an incident in admin, *Incidents* (`POST /api/admin/incidents`), which gives a reference `INC-…`, a service and a severity.
2. **Look at deep health**: `GET /api/admin/reliability` and `/api/admin/health`. Which services are not HEALTHY? Read the signals behind each status.
3. **Is money at risk?** Check:
   - open critical integrity findings;
   - payments in `needs_review`;
   - double-posting reports from support.

   If yes: P1, call financial operations, and **do not change data**.
4. **Is it a deployment?** If the last deploy was less than 2 h ago, consider rollback first (PRODUCTION_RUNBOOK §Rollback). Diagnose after.
5. **Communicate.** Update the status page (the incident's service/state drives `/api/status`), then post in the incident channel every 30 min.

## Playbooks

| Alert | Go to |
|---|---|
| API unavailable / readiness failing | PRODUCTION_RUNBOOK §Outage |
| Latency | PRODUCTION_RUNBOOK §Latency |
| Database (down, connections, locks, storage, backup) | DATABASE_RUNBOOK |
| Integrity violation | DATABASE_RUNBOOK §Ledger mismatch + DATA_INTEGRITY_MONITORING |
| Payments (circuit, failure ratio, needs review) | PAYMENT_RUNBOOK |
| Sync (stuck devices, refusals) | SYNC_RUNBOOK |
| Scheduler / backlogs / poison events | QUEUE_RUNBOOK |
| Webhook dead letters, API keys | WEBHOOK_RUNBOOK |
| Notifications (backlog, provider) | NOTIFICATION_RUNBOOK |
| Billing | BILLING_RUNBOOK |
| Security events | INCIDENT_RESPONSE.md, PRIVILEGED_ACCESS.md |
| Total loss / region | DISASTER_RECOVERY.md |

## Rules that hold under pressure

- **Never edit financial data.** No `UPDATE` or `DELETE` on `ledger_transactions`, `customer_accounts.balance_minor`, `payments` or `audit_logs`. The ledger triggers refuse most of these anyway. Do not disable triggers in production. Corrections go through the two-person correction flow.
- **Never mark a payment successful by hand.** Only a verified provider state may do that.
- **Never replay or "fix" a merchant's offline queue by hand.** Devices replay with the same operation ids. Tell the merchant to open the app online.
- **Prefer reversible actions:** rollback, feature flag off, pausing a job, scaling up. Read-only diagnosis before any write.
- **Every manual production action goes through the admin console (audited)** or is written into the incident timeline with the exact command.

## Closing

1. **Recovery verified.** Health is HEALTHY. The integrity incremental run since the incident started is clean (`POST /api/admin/jobs/integrity`). Backlogs are drained.
2. **Incident resolved** with a resolution text, and the status page updated.
3. **Post-incident review within 5 business days** for P1/P2: timeline, impact (merchants, operations, money), root cause, detection gap, follow-ups with owners. Error budget recalculated.
