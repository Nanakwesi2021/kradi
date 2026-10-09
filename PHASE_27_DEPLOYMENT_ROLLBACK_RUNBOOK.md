# KREDI MOROCCO — PHASE 27: DEPLOYMENT ROLLBACK & RECOVERY RUNBOOK

**Target Market:** Morocco  
**Execution Platform:** Antigravity  
**Document Identifier:** `PHASE_27_DEPLOYMENT_ROLLBACK_RUNBOOK.md`  

---

## 1. Executive Summary & Rollback Philosophy

Deployment rollbacks in financial platforms require a clear architectural separation between the **application container layer** and the **database schema layer**:

1. **Decoupled Architecture:** Application containers are completely stateless and can be rolled back in seconds by pointing to an earlier immutable Docker image tag.
2. **Expand-and-Contract Migrations:** All KREDI schema migrations follow the additive (expand-and-contract) model. New columns and tables are backward-compatible; older application code continues to run without errors against the newly migrated database schema.
3. **No Automatic Destructive DB Rollbacks:** Never execute `DROP TABLE` or rollback migrations automatically during an incident. Dropping database structures can cause irreversible financial data loss.

---

## 2. Release & Artifact Identification

Every KREDI release is uniquely and immutably identified by:
- **Git Commit SHA:** Full 40-character SHA and 7-character short SHA (e.g. `9f1d8c2`).
- **Semantic Release Tag:** `v0.20.0` (from `package.json`).
- **Container Registry URI:** `registry.kredi.ma/kredi-app:9f1d8c2`
- **Sentry Release Identifier:** `kredi-morocco@0.20.0-9f1d8c2`

---

## 3. Pre-Deployment Verification Protocol

Before initiating any release rollout:

1. **CI Build Validation:**
   - `npm run typecheck` passes with exit code 0.
   - `npm test` passes 100% of unit and integration suites.
   - `BUILD_STANDALONE=true npm run build` produces `.next/standalone/server.js`.
2. **Schema Migration Plan Verification:**
   ```bash
   DATABASE_URL="$TARGET_DB" node scripts/migrate.ts
   ```
   Must output: `0 pending migrations` or display non-destructive additive DDL.
3. **Rollback Authorization Gate:**
   - The on-call SRE and deploying engineer must identify the **Last Known Good (LKG) commit SHA** before executing the release command.

---

## 4. Rollback Triggers & Automated Detection

Initiate immediate application rollback if any of the following occur within **15 minutes** post-deployment:

| Trigger Metric | Threshold | Evaluation Window | Automated Action |
| :--- | :--- | :--- | :--- |
| **HTTP 5xx Error Spike** | Error rate $> 0.5\%$ | 3 minutes sliding | Halt rollout; trigger instant rollback |
| **Readiness Probe Failure** | `/api/health/ready` returns 503 | 2 consecutive probes | Container orchestrator rolls back automatically |
| **Checkout Latency Spike** | POS sales latency p95 $> 1000\text{ ms}$ | 5 minutes | Alert SRE; initiate manual rollback |
| **Ledger Invariant Violation** | `newFindings > 0` in integrity scan | Immediate | Halt deployment; roll back app; freeze accounts |

---

## 5. Application Rollback Execution Runbook (< 60 Seconds)

### Step 1: Revert Container Image Tag
Update the running container service to the Last Known Good (LKG) image tag:

```bash
# If using Docker Swarm / Container Runtime:
LKG_SHA="<PREVIOUS_GIT_SHA>"
docker service update \
  --image registry.kredi.ma/kredi-app:${LKG_SHA} \
  --update-parallelism 1 \
  --update-delay 5s \
  kredi-production-app

# If using Kubernetes:
kubectl rollout undo deployment/kredi-production-app
```

### Step 2: Ingress Health Verification
Monitor ingress logs as traffic drains to the restored replicas:
```bash
watch -n 2 "curl -sI https://app.kredi.ma/api/health/live | head -n 1"
# Expected: HTTP/1.1 200 OK
```

### Step 3: Readiness Diagnostic Confirmation
```bash
curl -sf https://app.kredi.ma/api/health/ready | jq .
# Expected: {"status":"ready","database":"connected","migrations":"current"}
```

---

## 6. Database Forward-Fix Strategy vs Point-In-Time Recovery

Because KREDI database migrations are non-destructive and backward-compatible:
1. **Application Rollback Alone Resolves 95% of Incidents:** The older application code safely ignores newly added database columns or indexes.
2. **Forward-Fix Migration (Preferred for DB issues):** If an index regression or constraint syntax error caused database saturation, deploy a forward-fixing migration (e.g. `0022_fix_index.sql`) rather than attempting a reverse migration.
3. **Point-In-Time Recovery (Emergency Data Corruption Only):** If a migration or operator script corrupted financial data, execute full PITR restore to a new instance per `PHASE_26_BACKUP_RECOVERY.md`.

---

## 7. Post-Rollback Operational Audit Checklist

- [ ] Confirm HTTP 5xx error rate drops below 0.05%.
- [ ] Confirm POS checkout latency p95 drops below 350ms.
- [ ] Execute `DATABASE_URL=... node scripts/migrate.ts` to verify schema integrity.
- [ ] Execute financial integrity scan (`runIntegrityChecks`) to verify 0 ledger violations.
- [ ] Document rollback reason, timeline, and root cause in incident tracker (`INC-XXXXXX`).
- [ ] Schedule blameless Post-Incident Review (PIR) within 72 hours.
