# KREDI Morocco — Disaster Recovery & Operational Runbook

**Phase:** Phase 8 Production Hardening, Security, QA, Performance & End-to-End Validation  
**Date:** 2026-10-05  
**Auditor:** ANTIGRAVITY Deep Audit Engine  
**Status:** **OPERATIONAL RUNBOOK READY**

---

## 1. Objectives & Metrics (§54)

| Metric | Target | Description |
|---|---|---|
| **RPO (Recovery Point Objective)** | **< 5 minutes** | Maximum allowable data loss in catastrophic outage. Achieved via continuous PostgreSQL Write-Ahead Log (WAL) archiving. |
| **RTO (Recovery Time Objective)** | **< 30 minutes** | Target time to restore full service from primary database failure. |
| **Availability Target** | **99.9%** | Monthly uptime excluding planned maintenance. |

---

## 2. Backup Strategy & Verification (§54)

### 2.1 Backup Topology
1. **Daily Full Backups**: Automated `pg_dump` physical snapshots taken daily at 02:00 UTC, encrypted at rest using AES-256, and pushed to offsite redundant cloud storage (e.g. S3 / GCS with object lock).
2. **Continuous WAL Streaming**: PostgreSQL WAL files archived every 60 seconds enabling Point-In-Time Recovery (PITR) to any exact second.
3. **Retention**: 30-day point-in-time recovery window; 12 monthly snapshots retained for statutory compliance.

### 2.2 Restoration Verification Runbook
```bash
# 1. Provision new target database instance
export TARGET_DATABASE_URL="postgres://kredi_admin:...@db-restore.internal:5432/kredi_prod"

# 2. Restore base snapshot
pg_restore --clean --if-exists -d "$TARGET_DATABASE_URL" /backups/kredi_base_latest.dump

# 3. Apply WAL archive up to specific recovery target
# recovery_target_time = '2026-10-05 12:00:00 UTC'

# 4. Verify Financial Ledger Integrity
npm run reconcile -- --all-shops
```

---

## 3. Incident Playbooks (§55)

### 3.1 Scenario A: Primary Database Outage
1. **Detection**: Monitoring alert triggers on `/api/health?ready=1` returning 503 or connection timeout.
2. **Immediate Action**:
   - Check if standby replica is in sync.
   - Promote read-replica to primary.
   - Update `DATABASE_URL` in environment / secret manager or switch DNS CNAME.
   - Re-deploy or restart application containers.
3. **Post-Incident**: Run platform-wide reconciliation script to verify zero ledger corruption.

### 3.2 Scenario B: Bad Database Migration Rollback (§53)
1. **Design Rule**: All migrations in KREDI are strictly **additive** (new nullable columns or new tables). Destructive drops/renames require a multi-stage migration across two deployment cycles.
2. **Rollback Action**:
   - Re-deploy previous application container image.
   - Because schema changes were non-destructive, the older app version continues to run without error.
   - If a rollback migration script exists (`drizzle-kit down`), review and execute after verifying no live data is truncated.

### 3.3 Scenario C: Digital Payment Provider Gateway Failure (§26)
1. **Impact**: Customers attempting online card payments receive `PAYMENT_UNAVAILABLE`.
2. **Protection**:
   - In-flight checkouts time out safely via `expiresAt` (15 minutes).
   - Offline cash sales and manual cash payments continue completely uninterrupted.
   - Webhook retries are buffered by the payment provider and processed idempotently once network connectivity restores.

### 3.4 Scenario D: SMS / WhatsApp Notification Gateway Outage (§32)
1. **Impact**: Outgoing receipts and balance update SMS are delayed.
2. **Protection**:
   - Financial ledger postings are **decoupled** from notification delivery. A failed SMS never rolls back a customer payment or credit transaction.
   - Outbox rows are tagged with `status = "failed"` with exponential backoff retries up to 5 attempts.
   - Web receipt tokens (`/r/[token]`) remain fully accessible in the customer portal.

### 3.5 Scenario E: Server State Rolled Back (Offline Sync Reconciliation)
1. **Impact**: After a PITR restore, the server's database is older than what merchant devices believe it to be.
2. **Protection**:
   - Because sync operations are idempotent, devices will naturally re-submit their pending queues once they reconnect.
   - The server processes these operations as new, safely restoring the missing ledger transactions without duplication or conflict.

---

## 4. Rollback Strategy (§56)

1. Next.js application deployments are immutable Docker containers tagged by git commit SHA.
2. If critical bugs or regressions are identified post-deploy, trigger zero-downtime traffic switch back to the previous stable release container tag via load balancer / orchestrator.
3. Health check `/api/health` guards container rolling updates to prevent bad builds from receiving live traffic.
