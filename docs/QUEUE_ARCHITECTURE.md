# Queue architecture (Phase 16 §19–§22)

KREDI has **no separate message broker**. Every queue is a PostgreSQL table, written in the same transaction as the change that caused it (transactional outbox). It is claimed by workers with `SELECT … FOR UPDATE SKIP LOCKED` plus a lease. This removes the hardest failure in money systems, "the change committed but the message was lost (or the reverse)", at the cost of the database doing queue work. That cost is measured in the Phase 16 report and is acceptable at the modelled scale (CAPACITY_PLAN.md).

## Consumers run in two places

1. `after()`: right after a write request has answered. This gives the lowest latency for receipts and webhooks; it is best effort.
2. **Scheduled jobs**: `POST /api/internal/jobs/{job}` with `Authorization: Bearer $KREDI_CRON_SECRET`, called by an external scheduler. This path is authoritative for retries, expiry and recovery. Every run is a `job_runs` row, and a partial unique index on running jobs means a job never runs twice at once (a skipped start is recorded). A run whose process died is closed as `failed: timed_out` when the next run starts after its timeout.

| Job | Schedule | Timeout | Does |
|---|---|---|---|
| `notifications` | every 1 min | 55 s | expire or confirm stale payments (provider-checked) → dispatch domain events → send due notifications → pick up export jobs |
| `webhooks` | every 1 min | 55 s | deliver due outbound webhooks (200 per run, 10 in parallel, 10 per endpoint) |
| `integrity` | every 15 min (incremental), nightly `?full=1` | 10 min | data-integrity checks (DATA_INTEGRITY_MONITORING.md) |
| `intelligence` | every 15 min | 10 min | anomalies, automated reminders, AI usage retention |
| `maintenance` | hourly | 10 min | purge rate-limit windows (> 2 days), job runs (> 30 days), delivered webhook history (> 90 days); close export jobs lost by a dead worker |

The legacy entry points `/api/internal/notifications` and `/api/internal/intelligence` now run through the same recorded runner.

## Queues

| Queue (table) | Producer | Consumer | Claim / lease | Retry policy | Max attempts → terminal | Dead letter | Ordering | Idempotency |
|---|---|---|---|---|---|---|---|---|
| `domain_events` | Ledger/customer/payment/dispute services, **in the money transaction** | `dispatchDomainEvents` | `FOR UPDATE SKIP LOCKED` per batch of 100; **one savepoint per event** (Phase 16) | Next run | 5 failed dispatches | Kept with `published_at` null, `dispatch_attempts = 5`, `dispatch_error`; counted on health | `created_at` (per batch); consumers do not depend on order | Unique notification per event; unique webhook delivery per (webhook, event) |
| `notifications` | Event dispatch; reminders | `deliverQueuedNotifications` | `processing` + lease 5 min, attempts + 1 at claim | Backoff 30 s × 2ⁿ, cap 30 min; circuit-open counts as an attempt | 5 → `failed` | `failed` rows; admin retry `/api/admin/notifications/:id/retry` | None needed | Unique per event; provider idempotency key `<id>:<attempt>` |
| `webhook_deliveries` | Event dispatch (allow-listed event types) | `processWebhookDeliveries` | `FOR UPDATE … SKIP LOCKED` → lease 60 s (`next_attempt_at`), attempts + 1; HTTP call **outside** any transaction | Backoff 30 s × 2ⁿ⁻¹ ± 20% jitter, cap 6 h; an endpoint failing 10 times in a row is paced to ≥ 15 min | 8 → `dead` | `dead` rows; merchant retry/replay (`/api/m/developers/deliveries/:id/retry`), admin (`/api/admin/outbound-webhooks/:id`) | Not guaranteed (documented to receivers) | Unique (webhook, event) for originals; receivers de-duplicate on `X-Kredi-Event-Id` |
| `payments` / `payment_attempts` | Customer initiation | Provider webhook (verified), status poll in `expireStalePayments` | State machine (`payment_events`), row lock on transition | Provider status checked before expiry | Attempt-level | `needs_review` + reconciliation findings | Per payment | Provider event id; one ledger posting per payment (`payments_ledger_tx_uq`) |
| `export_jobs` | Admin/report export request | `processExportJobs` (in `after()` and the notifications job) | `requested → processing` conditional update | None automatic (audited export) | — | `failed: worker_lost` after 30 min in processing | FIFO | Conditional claim |
| `sync_operations` (server side) | Device sync batch | Processed synchronously in the request | Unique (shop, operation id) | Device retries | 5 server attempts on the device → FAILED, kept | Device keeps FAILED items; admin `sync` views | Per batch order | Operation id = ledger `client_operation_id` |
| Device queue (IndexedDB) | Offline money actions | Sync engine | Per-device | Backoff with jitter 1 s → 5 min | 5 server errors → FAILED (kept, never discarded) | Sync page | Batch of 25, bounded requests per run | Operation id |

## Failure behaviour (§20), tested

| Failure | Behaviour | Test |
|---|---|---|
| Worker crash mid-send | Lease expires → re-claimed, sent again (at-least-once) | `phase5/notifications` (crash), `phase16/platform` (webhook lease) |
| Two workers at once | SKIP LOCKED: disjoint claims, no row claimed twice | `phase16/platform` (concurrent claims), `phase5/notifications` |
| Duplicate delivery | Unique indexes make re-enqueueing a no-op; receivers de-dup on event id | `phase16/platform` (re-dispatch) |
| Delayed delivery | Due time respected; overdue counted on health | `phase16/platform` |
| Poison / malformed message | Isolated by savepoint; dead-lettered after 5 tries; others flow | `phase16/reliability` (poison event) |
| Endpoint hangs | 10 s timeout; counted as a failure | `phase16/platform` |
| Provider outage | Bounded retries → failed/dead, retryable; circuit fails fast | `phase4/notifications`, `phase16/reliability` |
| Database outage | Claims fail; nothing changes state; next run resumes | By construction (transactions); not chaos-tested against a stopped server (UNVERIFIED) |
| Queue outage | Not applicable: the queue *is* the database | — |
| Financial event lost | Impossible by construction: the event commits with the ledger row (outbox) | `phase4` outbox tests |
| Infinite retry loop | Every queue has a max-attempts terminal state | All of the above |

## Retry safety (§22)

| Class | Operations | Mechanism |
|---|---|---|
| Safe retry | All GETs, health, reports | No side effects |
| Idempotent retry | Credit, payment, cash sale, reversal, customer creation (operation id unique per shop); sync batches; API v1 writes; notification/webhook enqueue; payment initiation (idempotency key) | DB unique constraints + replay returns the original result (`status: "replayed"`) |
| Unsafe retry (guarded) | Provider calls with money meaning (create payment, refund) | Provider idempotency key per attempt; KREDI state machine; never "succeeded" without a verified provider state; refund only once per payment |

**Measured on PostgreSQL 16:** 300 concurrent identical payments produced exactly 1 ledger row, and 50 concurrent reversals of one transaction produced exactly 1 reversal. See the Phase 16 report.
