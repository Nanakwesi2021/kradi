# Queue and scheduler runbook (Phase 16 §19–§21, §58)

The queues are PostgreSQL tables (QUEUE_ARCHITECTURE.md). The scheduler is an external cron calling `/api/internal/jobs/{job}` with the Bearer secret.

## Scheduler stopped (health `jobs` CRITICAL or WARNING)

| | |
|---|---|
| Symptoms | Notification backlog, unpublished events, payments not expiring, webhooks overdue, integrity stale |
| Diagnosis | `GET /api/admin/jobs` (last status, error, last success per job); scheduler logs; `KREDI_CRON_SECRET` set on the instances? (`jobs.signals.cronConfigured`) |
| Safe | Run a job now: `POST /api/admin/jobs/{job}` (audited; the same no-overlap lock applies). Restart the scheduler |
| Dangerous | Running jobs in a tight loop from a shell (each run is bounded, but floods the provider) |
| Recovery | Each job drains its backlog over the next runs (bounded batches) |
| Verification | `lastStatus = succeeded` and `stale = false` for all jobs; backlogs falling |

## A job keeps failing

`job_runs.error` holds the reason. Every job is made of independent steps (one failing step does not stop the others): read `result` for per-step `ok:false`, then the logs `job.step_failed` filtered by `traceId` of that run.

## Poison event (`event.dispatch_failed`, `deadLetter=true`)

1. Find it:
   ```sql
   select id, type, dispatch_attempts, dispatch_error, created_at
   from domain_events
   where published_at is null and dispatch_attempts >= 5;
   ```
2. Understand the error: the payload may reference something deleted, or a template may be missing.
3. Fix the code and deploy. Then make the event eligible again:
   ```sql
   update domain_events set dispatch_attempts = 0 where id = …;
   ```
   This is the only allowed manual write here; record it in the incident. It re-runs dispatch, which is idempotent (unique notification per event, unique webhook delivery per (webhook, event)).
4. **Never** set `published_at` by hand to "clear" it: that silently drops the customer message and the webhook.

## Backlogs

| Queue | Look at | Normal | Action |
|---|---|---|---|
| `domain_events` | `select count(*) from domain_events where published_at is null` | 0–100 | Scheduler running? Poison events? |
| `notifications` | Status counts | queued/retrying < 50 | NOTIFICATION_RUNBOOK |
| `webhook_deliveries` | Health `webhooks.overdue`, `dead` | overdue 0 | WEBHOOK_RUNBOOK |
| `export_jobs` | `processing` > 30 min | 0 | Closed as `worker_lost` by maintenance; the user re-requests |

## Worker crash

Nothing to do: leases expire (notifications 5 min, webhooks 60 s) and the next run re-claims the work. Delivery is at-least-once, so a message sent just before the crash may be sent twice. Receivers de-duplicate webhooks by event id; SMS duplicates are possible but rare (P3).
