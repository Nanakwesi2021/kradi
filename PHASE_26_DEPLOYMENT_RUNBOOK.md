# KREDI MOROCCO — PHASE 26: APPLICATION DEPLOYMENT RUNBOOK

**Target Market:** Morocco  
**Execution Environment:** Antigravity / Linux / Container Runtime  
**Deployment Status:** PREPARATION & STAGING VALIDATION ONLY (Production deployment PROHIBITED)  
**Document Identifier:** `PHASE_26_DEPLOYMENT_RUNBOOK.md`  

---

## 1. Overview & Architectural Principles

KREDI is deployed as a standalone Node.js container application compiled via Next.js 16 (`output: "standalone"`). This runbook provides the verified, step-by-step operational procedure for building, validating, deploying, and rolling back KREDI container instances across staging and production environments.

### Core Invariants:
1. **Zero Downtime:** Rolling updates with connection draining and health verification before routing traffic.
2. **Immutability:** Configuration injected exclusively via environment variables; containers contain no mutable secrets or local state.
3. **Least Privilege:** Non-root execution (`nextjs:nodejs`, UID/GID 1001) in an unprivileged Alpine container.
4. **Decoupled Migrations:** Database migrations are executed as a separate pre-deployment release job (`scripts/migrate.ts`) under an advisory lock before container rollouts start.
5. **No Production Deployment:** This phase validates deployment mechanics in staging. Production deployment remains strictly prohibited without separate, formal sign-off.

---

## 2. Container Build & Image Specification

### 2.1 Multi-Stage Dockerfile Validation
KREDI utilizes a 3-stage minimal Alpine build:
- **Stage 1 (`deps`):** Executes `npm ci` with frozen lockfile.
- **Stage 2 (`builder`):** Compiles application via Turbopack (`BUILD_STANDALONE=true npm run build`), creating minimal `.next/standalone` directory.
- **Stage 3 (`runner`):** Copies only standalone server, static public files, and `.next/static`. Total final image size is ~140MB uncompressed (~45MB compressed).

### 2.2 Security & System Settings
- **User:** Non-root `nextjs:nodejs` (UID 1001, GID 1001).
- **Filesystem:** Read-only root filesystem permitted, except temporary `/tmp` if required.
- **Signals:** Node.js listens for `SIGTERM` and `SIGINT` to gracefully drain inflight requests and close active PostgreSQL connection pools.
- **Resource Constraints (per instance):**
  - Minimum CPU: 0.5 vCPU
  - Recommended CPU: 1.0 vCPU
  - Minimum Memory: 512 MB
  - Recommended Memory: 1024 MB
  - Max Memory Limit: 1536 MB (OOM killer boundary)

---

## 3. Deployment Topology & Scaling Model

| Component | Staging Environment | Production Target |
| :--- | :--- | :--- |
| **Instance Count** | 1 instance | 2+ instances across separate availability zones |
| **Auto-scaling** | Disabled (fixed 1) | 2 to 6 instances based on CPU > 70% or Latency p95 > 250ms |
| **Ingress Proxy** | Cloudflare Edge + Container Ingress | Cloudflare Edge + Application Load Balancer |
| **Health Probes** | `/api/health/live` (30s) | `/api/health/live` (10s), `/api/health/ready` (15s) |
| **Graceful Termination** | 15 seconds | 30 seconds connection drain |

---

## 4. Pre-Deployment Verification Checklist

Before initiating any release:

- [ ] **Artifact Check:** Clean compilation achieved locally and in CI (`npm run typecheck` + `npm test` + `BUILD_STANDALONE=true npm run build`).
- [ ] **Secret Hygiene:** Verify all required variables defined in `PHASE_26_SECRETS_AND_ENVIRONMENT.md` are present in the target environment secret store.
- [ ] **Migration Assessment:** Verify pending migrations using dry-run mode:
  ```bash
  DATABASE_URL="$TARGET_DATABASE_URL" node scripts/migrate.ts
  ```
  Ensure 0 unplanned destructive schema changes or unlogged tables.
- [ ] **Database Health:** PostgreSQL connection count < 50% of pool maximum, replication lag < 1s, active backup snapshot available within the last 60 minutes.
- [ ] **External Services:** Payzone gateway sandbox status normal, SMS provider balance verified.

---

## 5. Step-by-Step Deployment Procedure

### Step 1: Automated Pre-Deployment Migration Job
Run the migration script as an ephemeral one-off task *before* modifying container traffic:
```bash
# Executed by CI/CD runner or container orchestrator job
DATABASE_URL="$DATABASE_URL" \
KREDI_SECRET="$KREDI_SECRET" \
node scripts/migrate.ts --run
```
- **Exit Code 0:** All migrations applied or already up to date under advisory lock (`LOCK_KEY = 4242016`). Proceed to Step 2.
- **Non-Zero Exit Code:** Release halted immediately. No application container changes occur.

### Step 2: Container Image Build & Push
```bash
# Build image tagged with immutable git commit SHA and release tag
GIT_SHA=$(git rev-parse --short HEAD)
docker build -t registry.kredi.ma/kredi-app:${GIT_SHA} .
docker push registry.kredi.ma/kredi-app:${GIT_SHA}
```

### Step 3: Rolling Container Deployment
Update container orchestrator with new image tag:
1. **Launch New Replicas:** Orchestrator launches `vNext` container alongside running `vCurrent`.
2. **Liveness Verification:** Container runtime executes initial HTTP probe:
   ```http
   GET /api/health/live HTTP/1.1
   Host: 127.0.0.1:3000
   ```
   Must return `200 OK` (`{"status":"ok","timestamp":"..."}`) within 5 seconds.
3. **Readiness Verification:** Ingress controller executes dependency check:
   ```http
   GET /api/health/ready HTTP/1.1
   Host: 127.0.0.1:3000
   ```
   Must return `200 OK` (`{"status":"ready","database":"connected","migrations":"current"}`).
4. **Traffic Shift:** When `vNext` passes readiness probes twice consecutively, ingress routes traffic to `vNext`.
5. **Graceful Draining:** Orchestrator sends `SIGTERM` to `vCurrent`. Inflight transactions have 30 seconds to complete before SIGKILL.

---

## 6. Post-Deployment Smoke Tests

Immediately execute the post-deployment verification suite:

1. **Edge TLS & Headers:**
   ```bash
   curl -sI https://staging.kredi.ma/api/health | grep -E "Strict-Transport-Security|X-Content-Type-Options|X-Frame-Options"
   ```
   *Expected:* All three security headers present; HSTS `max-age=63072000`.

2. **Database Readiness Probe:**
   ```bash
   curl -sf https://staging.kredi.ma/api/health/ready | jq .
   ```
   *Expected:* `"status": "ready"`, `"database": "connected"`.

3. **Scheduled Job Authentication Gate:**
   ```bash
   curl -s -o /dev/null -w "%{http_code}" -X POST https://staging.kredi.ma/api/internal/jobs/notifications
   ```
   *Expected:* HTTP `401 Unauthorized` or `404 Not Found` (when secret unconfigured). Proves endpoint is not publicly open.

4. **Merchant Session Smoke Test:**
   Execute a simulated synthetic merchant login flow in staging to confirm cookie setting, CSRF validation, and ledger query response times < 150ms.

---

## 7. Rollback Runbook (Automated & Manual)

### 7.1 Rollback Triggers (P0 Severity)
Initiate immediate rollback if any of the following occur within 15 minutes of deployment:
- HTTP 5xx error rate exceeds 0.5% over a 3-minute sliding window.
- Database connection pool exhaustion alerts fire (> 90% pool utilization).
- Readiness probe fails 3 consecutive times on any instance.
- Financial transaction discrepancy detected by Phase 23 ledger assertions.

### 7.2 Application Container Rollback (Instant < 60s)
Revert the container image tag to the previously running immutable commit SHA:
```bash
PREV_SHA="<LAST_KNOWN_GOOD_SHA>"
# For Docker / Container Platform:
docker service update --image registry.kredi.ma/kredi-app:${PREV_SHA} kredi-service
# Or for Kubernetes / Cloud Run / PaaS:
kubectl rollout undo deployment/kredi-app
```
Because KREDI migrations are backward-compatible (expand-and-contract model), older application versions can safely run against the newly migrated schema.

### 7.3 Database Rollback Protocol
- **Non-destructive additive migrations (default):** Do NOT roll back database schema. The previous application code simply ignores newly added columns or tables.
- **Emergency rollback required:** If a migration introduced a severe index regression or locking bug:
  1. Assess point-in-time recovery vs targeted corrective script.
  2. Apply forward-fixing corrective migration rather than dropping tables.
  3. If point-in-time recovery is required, follow `PHASE_26_BACKUP_RECOVERY.md`.

---

## 8. Operational Boundaries & Compliance

- **Production Prohibitions:** Live deployment commands (`kubectl apply -f prod/`, cloud service deployment to production projects) are **STRICTLY PROHIBITED** during Phase 26.
- **Staging Isolation:** All deployment testing in this phase was conducted against staging environments with synthetic merchant accounts.
