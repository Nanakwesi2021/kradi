# Service dependency map and failure domains (Phase 16 §3–§4)

Classification:
- **CRITICAL**: a failure affects financial integrity or core operations.
- **IMPORTANT**: a failure affects major functionality but not the ledger.
- **NON-CRITICAL**: a failure affects secondary features only.

"Sync" in the Mode column means the request waits for the dependency; "async" means the work happens after the response or in a scheduled job.

## Dependencies

| Dependency | Class | Mode | Used by | Failure propagates to |
|---|---|---|---|---|
| PostgreSQL primary | CRITICAL | sync | everything with state | every API except liveness; readiness turns 503 |
| Ledger service (`domain/ledger.ts`, DB triggers) | CRITICAL | sync | credit, payment, reversal, sync, v1 API | money operations refused (never half-applied: one transaction) |
| Authentication (`sessions`, OTP) | CRITICAL | sync | every authenticated route | sign-in impossible; existing sessions keep working while the DB is up |
| SMS provider (OTP) | CRITICAL for *new* sign-ins, NOT CONFIGURED | sync (OTP request) | login | new logins impossible; existing sessions unaffected |
| Application instance (Next.js) | CRITICAL | sync | all | load balancer removes it (readiness); stateless, others continue |
| Scheduler (cron → `/api/internal/jobs/*`) | IMPORTANT, NOT PRESENT | async | retries, expiry, webhooks, integrity, purges | backlogs grow; jobs health turns CRITICAL; no money effect |
| Payment provider | IMPORTANT, NOT CONFIGURED | sync (create), async (webhook, status poll) | online customer payments | payment stays initiated/pending/failed; never "succeeded" without verified provider state; in-shop payments unaffected |
| Offline sync endpoint | IMPORTANT | sync | merchant devices | operations stay queued on the device (IndexedDB), retried with backoff |
| Notification channels (SMS/WhatsApp/email/push) | NON-CRITICAL for money, NOT CONFIGURED | async | receipts, reminders | messages retried, then FAILED (retryable); money already posted |
| Merchant webhook endpoints | NON-CRITICAL | async | integrations | deliveries retried with backoff, then dead letter |
| AI model provider | NON-CRITICAL | sync (assistant) | assistant classifier | deterministic answers; circuit opens |
| Analytics / BI (same DB) | NON-CRITICAL | sync (admin pages) | admin reports | slow report; bounded by statement_timeout 15 s |
| DNS / TLS / CDN | CRITICAL (reachability), NOT PRESENT | — | clients | app unreachable; offline mode keeps recording on devices |

## Internal call graph (synchronous parts of a money request)

```text
route() ─▶ sessions (auth) ─▶ rate_limit_counters (1 upsert) ─▶ ledger service
              │                                                    │ one DB transaction:
              │                                                    │  lock account row → insert ledger row
              │                                                    │  → update cached balance → audit_logs
              │                                                    │  → domain_events (outbox)
              └─ nothing external is called before the response ◀──┘
after()  ─▶ dispatchDomainEvents ─▶ notifications / webhook_deliveries (enqueue)
         ─▶ deliverQueuedNotifications ─▶ SMS adapter (breaker + 15 s timeout)
         ─▶ processWebhookDeliveries ─▶ merchant endpoint (SSRF check + 10 s timeout)
```

No external call sits on the money path. That is the key isolation property, and it is tested: `tests/phase4/notifications.test.ts` (failure isolation), `tests/phase16/platform.test.ts` (webhooks), and `tests/phase16/reliability.test.ts` (payment provider timeout and circuit).

## Failure domain analysis

For each failure, the table answers eight questions:
1. What happens?
2. What does the user see?
3. What data can be lost?
4. What retries occur?
5. What is idempotent?
6. What gets queued?
7. What needs manual intervention?
8. How is recovery detected?

| Failure | 1–2 What happens / user sees | 3 Data loss | 4 Retries | 5 Idempotent | 6 Queued | 7 Manual | 8 Recovery detected by |
|---|---|---|---|---|---|---|---|
| Browser crash / tab closed | Operation either reached the server or sits in IndexedDB | None after "saved locally" | Sync engine on next open | Operation id (server unique per shop) | Device queue | None | Sync page, `sync_devices.queue_size` |
| Phone lost / storage wiped | Unsynced operations on that device lost | **Unsynced offline operations** (inherent to offline-first) | — | — | — | Merchant re-enters; oldest-pending alert warns earlier | `alert_sync_oldest_pending_hours` |
| Network down / flapping | Offline banner; money recorded locally | None | Backoff with jitter, 1 s … 5 min | Yes | Device queue | None | Network state engine; queue drains |
| DNS / CDN / TLS failure | Site unreachable; installed PWA works offline | None | Device | Yes | Device queue | Provider/DNS fix | External uptime check (to be configured) |
| App instance crash | Requests on that instance fail; LB retries elsewhere | In-flight request: committed or not (one transaction) | Client retries with the same operation id | Yes | — | None | Liveness/readiness, restart |
| Instance crash during `after()` work | Notification/webhook not sent yet | None (outbox rows) | Scheduler jobs pick them up; leases expire | Notifications unique per event; webhooks unique per (webhook, event) | Outbox | None | Backlog signals on deep health |
| Scheduler stopped | Retries, expiry, webhook retries, integrity checks stop | None | — | — | Backlogs grow | Restart scheduler | `jobs` service CRITICAL (no success within 3 intervals) |
| Database down | All API calls 5xx/503; readiness 503; offline mode on devices | None committed is lost; uncommitted requests fail cleanly | Devices retry; LB holds | Yes | Device queues | Restore/failover (DATABASE_RUNBOOK) | Readiness, `database` health |
| Database slow / locks | Latency up; statement_timeout 15 s cancels runaway queries | None (transaction rollback) | Client retry, same operation id | Yes | — | Investigate long queries | p95/p99 per route, pg_stat_activity |
| Connection pool exhausted | Requests wait up to 5 s for a connection, then fail | None | Client retry | Yes | — | Scale instances/pool, check leaks | Error rate, latency; stress test showed queueing, not errors (see report) |
| Payment provider timeout/outage | Customer sees "payment could not start"; nothing charged as far as KREDI knows | None | Customer retries (new attempt); status checks by job | Provider idempotency key per attempt | Payment rows | Review `needs_review` payments | `payments` health, reconciliation findings |
| Provider webhook delayed / duplicated | Payment stays pending, later confirmed once | None | Provider retries; status poll on expiry | Webhook event id + payment state machine | — | None | Payment reconciliation |
| SMS/WhatsApp/email outage | Money posted; receipt message delayed, then FAILED | None (message kept) | 5 attempts with backoff; circuit opens | Unique per event | `notifications` | Retry failed messages (admin) | `notifications` health, circuit state |
| AI provider outage | Assistant falls back to deterministic answers | None | None (breaker) | n/a | — | None | `providers` circuit state |
| Merchant webhook endpoint down | Integration misses events temporarily | None (delivery rows kept) | 8 attempts, backoff 30 s → 6 h with jitter, then dead | Event id (receiver de-dup) | `webhook_deliveries` | Retry/replay dead letters | `webhooks` health (overdue, dead) |
| Cache failure | Not applicable: no cache layer | — | — | — | — | — | — |
| Object storage failure | Not applicable: none used | — | — | — | — | — | — |
| Cloud region loss | Total outage; devices keep recording offline | Up to the backup RPO (see DISASTER_RECOVERY.md) | Devices replay queues after restore (idempotent) | Yes | Device queues | Restore in another region | Readiness from the new region |
| Bad deployment | Errors or wrong behaviour | None if migrations are additive | — | — | — | Roll back app; forward-fix DB | Smoke tests, error budget alerts |
| Deployment pipeline down | Cannot ship fixes | None | — | — | — | Manual deploy procedure | — (no pipeline exists yet) |

**Data that can genuinely be lost:**
- Offline operations on a device that is destroyed before it syncs.
- Committed data since the last backup in a total-region loss, bounded by the backup/PITR policy.

Everything else is either committed in a single transaction or kept in an outbox row.
