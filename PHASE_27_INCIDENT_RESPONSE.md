# KREDI MOROCCO — PHASE 27: INCIDENT MANAGEMENT PROCESS & RUNBOOKS

**Target Market:** Morocco  
**Execution Platform:** Antigravity  
**Document Identifier:** `PHASE_27_INCIDENT_RESPONSE.md`  

---

## 1. Executive Summary & Incident Management Lifecycle

The KREDI incident response process defines the end-to-end operational protocol for containing, mitigating, and recovering from production failures. KREDI enforces an 11-stage incident lifecycle that prioritizes financial protection and tenant isolation over operational convenience:

```text
[1. Detect] ──> [2. Classify] ──> [3. Assign Owner] ──> [4. Contain] ──> [5. Protect Funds]
                                                                                │
[11. PIR] <── [10. Document] <── [9. Communicate] <── [8. Validate] <── [7. Recover] <── [6. Investigate]
```

---

## 2. The 11-Step Incident Response Standard

1. **Detect Incident:** Automated telemetry triggers alert or merchant/operator submits issue.
2. **Classify Severity:** Triage into SEV-1, SEV-2, SEV-3, or SEV-4 per `PHASE_27_ALERTING_POLICY.md`.
3. **Assign Incident Commander (IC):** On-call primary engineer assumes IC role; opens incident ticket (`createIncident()`, e.g. `INC-XXXXXX`).
4. **Contain the Problem:** Halt propagation (e.g. enable Cloudflare WAF maintenance mode, freeze affected tenant shop, or isolate malfunctioning worker).
5. **Protect Customers & Funds:** Ensure immutable ledger records remain locked against invalid updates; enforce cash-only POS fallback.
6. **Investigate Root Cause:** Trace execution via `traceId`, review structured logs, query `audit_logs` and PostgreSQL locks.
7. **Recover Safely:** Follow the specific scenario runbook; apply forward-fix or roll back container image tag.
8. **Validate Financial & Data Integrity:** Execute `runIntegrityChecks(db)` to confirm 0 balance mismatches and 0 broken chains.
9. **Communicate Appropriately:** Update merchant dashboard status banner; notify executive stakeholders. For privacy breaches, notify Moroccan regulatory authorities (CNDP under Law 09-08) within mandatory legal timeframes.
10. **Document Incident:** Record all timeline milestones, impacted merchants, and corrective actions in `incidentEvents`.
11. **Post-Incident Review (PIR):** Blameless retrospective completed within 72 hours; action items assigned in issue tracker.

---

## 3. The 12 Specific Operational Scenario Runbooks

### Runbook 1: Total Application Outage (HTTP 502 / 503 Spike)
1. **Containment:** Check Cloudflare Edge status; verify origin container health at `/api/health/live`.
2. **Investigation:** Inspect container memory/CPU utilization. If OOM killer triggered, verify memory leak in logs.
3. **Recovery:** Trigger instant rolling restart via container runtime; if regression occurred post-deploy, roll back container image tag to previous Git SHA.
4. **Validation:** Verify `/api/health/ready` returns HTTP 200.

### Runbook 2: PostgreSQL Database Outage
1. **Containment:** Return HTTP 503 on incoming writes to prevent partial transaction drops.
2. **Investigation:** Inspect cloud database console; check disk volume saturation and connection pool exhaustion.
3. **Recovery:** If primary instance is unresponsive, trigger managed Multi-AZ failover to synchronous standby replica.
4. **Validation:** Connect via bastion; run `SELECT 1`; confirm replication lag is zero; restart application containers to re-establish connection pools.

### Runbook 3: Suspected Data Breach / Tenant Isolation Violation
1. **Containment:** Immediately revoke actor session (`sessions.revoked_at = now()`); block source IP at Cloudflare WAF.
2. **Investigation:** Query `audit_logs` for `action = 'auth.auth_denied'` and `entityType = 'shop'`. Identify all queried record IDs.
3. **Recovery:** Invalidate all active merchant tokens for affected shop; force re-authentication via SMS OTP.
4. **Compliance:** Document data scope; report breach to the CNDP (Commission Nationale de contrôle de la protection des Données à caractère Personnel) pursuant to Moroccan Law 09-08 requirements.

### Runbook 4: Financial Ledger Inconsistency (INT-... Violation)
1. **Containment:** **IMMEDIATELY FREEZE** affected customer account (`customer_accounts.status = 'frozen'`).
2. **Investigation:** Query `ledger_transactions` for `account_id`; compare balance sequence against stored balance.
3. **Recovery:** DO NOT UPDATE DATABASE DIRECTLY. Create an offsetting administrative correction (`postCorrection()`) with mandatory two-person approval.
4. **Validation:** Re-run `runIntegrityChecks()`; verify 0 violations before unfreezing account.

### Runbook 5: Payzone Payment Gateway Outage
1. **Containment:** Trip the payment circuit breaker (`withBreaker('payzone')`); display cash-only fallback on POS.
2. **Investigation:** Contact Payzone Morocco technical support NOC; verify gateway status page.
3. **Recovery:** Once gateway restores service, verify half-open probe succeeds.
4. **Validation:** Reconcile all pending payments created during outage window via Payzone query API.

### Runbook 6: Infobip SMS Gateway Outage
1. **Containment:** Fail over outbound notifications to secondary backup channel or email fallback where configured.
2. **Investigation:** Verify Infobip account balance and API connectivity; check Moroccan MNO route health.
3. **Recovery:** Switch primary provider route back to Infobip once dispatch test succeeds.
4. **Validation:** Ensure notification backlog drops below 10 messages.

### Runbook 7: Background Queue / Webhook Engine Failure
1. **Containment:** Halt new webhook delivery claims by pausing `webhooks` cron job.
2. **Investigation:** Check for poison messages with malformed payloads blocking workers; inspect `job_runs.error`.
3. **Recovery:** Move poison delivery to dead-letter queue (`status = 'dead'`); deploy code fix; resume worker.
4. **Validation:** Monitor `overdue` delivery count until it reaches zero.

### Runbook 8: Authentication Compromise (Stolen Admin Credentials)
1. **Containment:** Terminate all active sessions for the compromised admin user (`sessions.revoked_at = now()`).
2. **Investigation:** Audit all actions taken by `actorUserId` in `audit_logs` over the preceding 24 hours.
3. **Recovery:** Revoke admin role (`revokeAdminRole()`); enforce password and phone re-verification.
4. **Validation:** Verify admin permissions matrix (`platformAdmins`).

### Runbook 9: Secret / API Key Exposure
1. **Containment:** Identify exposed credential (`KREDI_SECRET`, `PAYMENT_API_SECRET`, etc.).
2. **Investigation:** Inspect git commit history and public repositories; verify if secret was accessed.
3. **Recovery:** Follow `PHASE_26_SECRETS_AND_ENVIRONMENT.md` rotation procedure: generate fresh secret, inject into secret manager, trigger rolling container restart, revoke old secret at provider.
4. **Validation:** Verify application boots and authenticates successfully with rotated secret.

### Runbook 10: Failed / Defective Deployment
1. **Containment:** Freeze pipeline; halt in-progress rollouts.
2. **Investigation:** Review Sentry errors and HTTP 5xx spikes post-release.
3. **Recovery:** Follow `PHASE_26_DEPLOYMENT_RUNBOOK.md` §7: revert image tag to last known good Git SHA ($< 60\text{ s}$).
4. **Validation:** Confirm readiness probes pass on all restored replicas.

### Runbook 11: Corrupted Database Migration
1. **Containment:** Application boot will fail schema check in `readiness()`; halt traffic.
2. **Investigation:** Inspect `scripts/migrate.ts` output and PostgreSQL error logs for failed DDL.
3. **Recovery:** Apply forward-fixing migration to resolve syntax/constraint error. If schema state is indeterminate, restore point-in-time snapshot to isolated instance.
4. **Validation:** Confirm `DATABASE_URL=... node scripts/migrate.ts` reports 0 pending migrations and journal matches schema.

### Runbook 12: Disaster Recovery / Backup Restoration Execution
1. **Containment:** Declare Sev-1 Disaster; activate Cloudflare static maintenance page.
2. **Investigation:** Confirm data loss or primary database corruption event.
3. **Recovery:** Execute `PHASE_26_BACKUP_RECOVERY.md` runbook: provision new RDS instance, restore point-in-time WAL snapshot, point secret manager to new DB host.
4. **Validation:** Execute `scripts/dr-drill.sh` validation checks; verify 100% financial fingerprint match; resume traffic.
