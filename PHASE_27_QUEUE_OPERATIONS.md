# KREDI MOROCCO — PHASE 27: QUEUE OPERATIONS, WORKERS & DEAD-LETTER RECOVERY

**Target Market:** Morocco  
**Execution Platform:** Antigravity  
**Document Identifier:** `PHASE_27_QUEUE_OPERATIONS.md`  

---

## 1. Executive Summary & Queue Architecture

KREDI avoids heavyweight, fragile external queue brokers (such as RabbitMQ or Kafka) by executing transactional queue and worker mechanics directly within PostgreSQL. This architecture guarantees strict consistency: outbox events and database writes commit atomically in the same ACID transaction.

### Primary Queues & Asynchronous Pipelines:
1. **Domain Events Outbox (`domain_events`):** High-throughput transactional outbox holding domain milestones for webhook generation and asynchronous subscribers.
2. **Outbound Webhook Delivery Queue (`webhook_deliveries`):** Outbound HTTP delivery pipeline with leases, backoff, and dead-letter queues.
3. **Scheduled Background Jobs (`job_runs`):** 7 recurring jobs executed under partial unique index locks with automatic stale job reaping.
4. **Notifications Outbox (`notifications`):** Merchant and customer SMS messages with retry and opt-out tracking.
5. **Offline Sync Queue (`sync_operations`):** Idempotent operation ingest queue from mobile POS clients.

---

## 2. Queue Telemetry & Operational Health Signals

| Queue Subsystem | Key Telemetry Metric | Normal Baseline | Warning Alert (P2) | Critical Alert (P1) | Operational Risk |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Outbound Webhooks** | `overdue` deliveries | 0 overdue | $\ge 25$ overdue deliveries | $\ge 100$ overdue deliveries | Partner developers miss transaction receipts. |
| **Outbound Webhooks** | `dead` delivery count | 0 dead | $\ge 5$ dead in 1 hour | $\ge 20$ dead in 1 hour | Exhausted retries; partner endpoint offline. |
| **Domain Events Outbox** | Unpublished event age | $< 10\text{ seconds}$ | Unpublished $> 5\text{ mins}$ | Unpublished $> 15\text{ mins}$ | Dispatcher worker stalled or crashed. |
| **Notification Outbox** | Queued backlog count | $< 10$ messages | $\ge 50$ queued $> 10\text{ mins}$ | $\ge 200$ queued $> 10\text{ mins}$ | SMS gateway congestion or telco outage. |
| **Offline Sync Queue** | Oldest pending sync age | $< 1\text{ hour}$ | Pending $> 12\text{ hours}$ | Pending $> 24\text{ hours}$ | Device network disconnected or blocked. |
| **Scheduled Jobs** | Consecutive failed runs | 0 failures | 1 failed run | $\ge 2$ consecutive failures | Critical background task not executing. |
| **Scheduled Jobs** | Schedule stalling | Time $\le 2\times\text{interval}$ | Time $> 3\times\text{interval}$ | Time $> 5\times\text{interval}$ | External scheduler or cron trigger stopped. |

---

## 3. Transactional Worker Mechanics & Lock Contention

### 3.1 Lease-Based Processing with SKIP LOCKED
Outbound deliveries and outbox events are claimed using short, non-blocking transactional leases:

```sql
SELECT id FROM webhook_deliveries
WHERE status IN ('pending', 'retrying')
  AND next_attempt_at <= now()
ORDER BY next_attempt_at ASC
FOR UPDATE SKIP LOCKED
LIMIT 50;
```

### 3.2 Idempotency Invariants & Crash Resilience
1. **Network Calls Outside DB Transactions:** HTTP requests to partner endpoints or external gateways are executed **strictly outside** any PostgreSQL transaction block. This prevents remote timeouts from holding open database row locks.
2. **Worker Crash Resilience:** When a worker claims an item, it advances `next_attempt_at = now() + 60s` (the lease). If the container process terminates abruptly mid-call, the item becomes eligible for re-processing automatically once the lease expires.
3. **At-Least-Once Delivery:** Deliveries are at-least-once. Outbound webhooks transmit unique event IDs (`X-Kredi-Event-Id`) so partner systems can deduplicate.

---

## 4. Dead-Letter Recovery & Poison Message Runbook

When an item exhausts `MAX_ATTEMPTS = 8`, it is marked `status = 'dead'`.

> [!CAUTION]
> **No Blind Replays:** Operators must never execute bulk re-queue queries on dead-letter tables without diagnosing the root cause. Replaying poison messages can trigger cascading upstream failures.

### Step-by-Step Operator Runbook:

```mermaid
graph TD
    Alert[Dead-Letter Alert Fires: status = 'dead'] --> Inspect[Inspect Dead Letters via /api/admin/reliability]
    Inspect --> Diagnose{Diagnose Failure Reason}
    Diagnose -->|Target URL Broken / 404 / 410| Disable[Disable Partner Webhook Endpoint]
    Diagnose -->|Network Timeout / 503| Validate[Verify Target Endpoint Has Recovered]
    Diagnose -->|Malformed Payload / 400| Fix[Investigate Bug; Write Forward-Fix]
    Validate --> Replay[Execute Administrative Replay via /api/admin/reliability/retry]
    Replay --> Confirm[Confirm Delivery Status = 'delivered']
```

1. **Inspect Dead-Letter Queue:**
   - Authorize as an `operations_admin`.
   - Query `deadLetters(db, actor)` or access `/api/admin/reliability`.
   - Inspect masked host (`new URL(url).host`), response status, and `lastError`.
2. **Diagnose Failure Pattern:**
   - If response is `HTTP 404` or `HTTP 410`: The partner endpoint no longer exists. Disable the webhook in admin to stop noise.
   - If response is `HTTP 502/503` or timeout: Partner server was down. Ping the endpoint with an empty ping check.
3. **Execute Targeted Replay:**
   - Execute single-delivery replay:
     ```bash
     POST /api/admin/reliability/deliveries/:id/retry
     Body: { "mode": "retry" }
     ```
   - Verify delivery succeeds and `status` transitions to `delivered`.
   - All replay actions write immutable compliance audit records (`admin.webhook_delivery_retried`).

---

## 5. Stalled Scheduled Job Recovery Protocol

If a job is reported `stale` by `jobHealth()`:

1. **Verify Running State:**
   ```sql
   SELECT id, job, status, started_at, timeout_at 
   FROM job_runs 
   WHERE job = '<job_name>' AND status = 'running';
   ```
2. **Reap Stalled Run:**
   - If the container died, `runJob()` automatically reaps expired runs on the next invocation where `timeout_at < now()`.
   - In emergency situations, manually terminate the stuck lock:
     ```sql
     UPDATE job_runs 
     SET status = 'failed', error = 'operator_reaped', finished_at = now() 
     WHERE id = '<run_id>' AND status = 'running';
     ```
3. **Trigger Immediate Execution:**
   - Issue authorized curl request to the job route:
     ```bash
     curl -s -X POST https://app.kredi.ma/api/internal/jobs/<job_name> \
       -H "Authorization: Bearer $KREDI_CRON_SECRET"
     ```
   - Verify HTTP 200 response with `{"status":"succeeded"}`.
