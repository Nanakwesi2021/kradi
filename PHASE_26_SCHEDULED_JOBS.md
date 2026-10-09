# PHASE 26: PRODUCTION INFRASTRUCTURE & ENVIRONMENT CONFIGURATION
## INTERNAL SCHEDULED JOBS & BACKGROUND WORKERS SPECIFICATION

**Target Market:** Morocco  
**Scheduler Endpoint:** `POST /api/internal/jobs/[job]`  
**Scheduler Authorization:** `Authorization: Bearer $KREDI_CRON_SECRET`  
**Status:** Canonical Scheduled Jobs Specification  

---

## 1. Job Registry & Execution Topology

KREDI decouples asynchronous event dispatching and heavy financial maintenance from web request threads. Scheduled jobs execute via dedicated HTTP endpoints triggered by an external cloud scheduler (Cloudflare Cron Triggers or AWS EventBridge):

| Job Identifier | Frequency | Hard Timeout | Key Responsibilities | Failure Alerting |
|---|---|---|---|---|
| `notifications` | Every 60s | 55 seconds | Scans `domain_events` outbox; dispatches customer SMS via Infobip; handles retry backoff. | Alert if last success > 3m |
| `webhooks` | Every 60s | 55 seconds | Delivers merchant-registered outbound webhooks; verifies backoff quotas. | Alert if last success > 3m |
| `finance` | Every 900s (15m) | 600 seconds | Ingests provider settlement reports; recovers unposted payments; executes open refunds. | Alert if last success > 45m |
| `integrity` | Every 900s (15m) | 600 seconds | Runs ledger chain hash verification; compares cached balances with double-entry lines. | **P1 Alert on mismatch** |
| `intelligence` | Every 900s (15m) | 600 seconds | Computes merchant credit risk scores, overdue debt alerts, and cash flow projections. | Alert if last success > 45m |
| `commerce` | Every 300s (5m) | 280 seconds | Low-stock inventory alert scans; PO status sweeps; dropship fulfillment updates. | Alert if last success > 15m |
| `maintenance` | Every 3600s (1h) | 600 seconds | Purges expired OTP tokens (> 15m), stale sessions (> 30d), and old rate limit buckets. | Alert if last success > 3h |

---

## 2. Concurrency & Overlap Protection

To prevent concurrent invocations from colliding or overwhelming the database:
1. **Partial Unique Index:**
   The `job_runs` table enforces an active database constraint:
   ```sql
   CREATE UNIQUE INDEX job_runs_active_uq ON job_runs (job) WHERE status = 'running';
   ```
2. **Atomic Lock Acquisition:**
   When a scheduler triggers a job, the runner executes:
   ```typescript
   const [run] = await db
     .insert(jobRuns)
     .values({ job, timeoutAt: new Date(Date.now() + timeoutMs), traceId: obs.traceId })
     .onConflictDoNothing()
     .returning({ id: jobRuns.id });
   ```
3. **Skipping Parallel Runs:**
   If a previous invocation is still active, `onConflictDoNothing()` returns `null`. The runner logs `job.skipped: already_running` and returns HTTP 200 `{ status: "skipped" }`.
4. **Dead Process Reaping:**
   If a container crashes mid-job, the subsequent run detects `status = 'running' AND timeout_at < NOW()`, automatically marks the orphaned record as `failed: timed_out`, and begins the new execution cleanly.

---

## 3. Scheduler Security & Invariants

1. **Authentication:**
   All requests must provide an `Authorization: Bearer <token>` header matching `$KREDI_CRON_SECRET`.
2. **Constant-Time Comparison:**
   Tokens are validated using `timingSafeEqual()` to eliminate timing attack vectors.
3. **Endpoint Disablement:**
   If `KREDI_CRON_SECRET` is unset in the environment, the endpoint immediately returns HTTP 404 (pretending the endpoint does not exist).
4. **Zero Job Secrets in Query Strings:**
   Query parameters like `?secret=...` are strictly rejected; authentication is confined to the HTTP headers.
5. **Payload Security:**
   Jobs are idempotent and self-contained; they do not accept untrusted arbitrary SQL or command arguments from the request body.

---

## 4. Cloud Scheduler Configuration

### Cloudflare Cron Triggers Configuration (`wrangler.toml`):
```toml
name = "kredi-cron-dispatcher"
main = "src/cron.ts"

[triggers]
crons = [
  "* * * * *",    # notifications & webhooks (every 1m)
  "*/5 * * * *",  # commerce (every 5m)
  "*/15 * * * *", # finance, integrity, intelligence (every 15m)
  "0 * * * *"     # maintenance (hourly)
]
```
Worker script dispatches signed HTTPS POST requests with retry handling to `https://api.kredi.ma/api/internal/jobs/{job}`.
