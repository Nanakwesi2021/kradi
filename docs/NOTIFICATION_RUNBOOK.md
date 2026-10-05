# Notification runbook (Phase 16 §33, §58)

**Status:** no production SMS, WhatsApp, email or push provider is configured. In production, messages become `skipped: provider_unavailable` (never "sent"), and OTP sign-in needs an SMS provider. **No production SMS provider is a launch blocker.**

**Architecture:**
- a domain event (committed with the money) becomes a `notifications` row (unique per event);
- a worker claims it with a lease and sends it through the channel adapter, with a circuit breaker and a 15 s timeout;
- the result is `sent`; it becomes `delivered` only on a signed delivery receipt.

There are 5 attempts with backoff (30 s → 30 min). After that the message is `failed` and can be retried. A notification failure can never block or roll back money (tested in `phase4/notifications`).

| Symptom | Diagnosis | Safe action | Dangerous action |
|---|---|---|---|
| Backlog (queued/retrying growing) | Deep health `notifications`; `jobs` freshness; circuit `notify:sms:<provider>` | Scheduler running? Provider status page | Raising batch sizes during a provider outage |
| Provider outage | Circuit open; `last_error = circuit_open` or a provider error | Wait. Messages fail after 5 attempts (≈ 1 h of backoff) and stay retryable: `POST /api/admin/notifications/:id/retry` once the provider is back | Bulk-retrying old reminders (customers get stale messages; check the dates first) |
| OTP not received | `/dev/outbox` (development only); provider logs; OTP rate limits (3 per 10 min, 10 per day per phone) | Wait for the rate window; support verifies identity per SUPPORT_RUNBOOK | Disabling OTP rate limits |
| Duplicate SMS | Two attempts across a crash (lease expiry) | Expected rarely (at-least-once) | — |
| Wrong language | `notifications.locale` (the recipient's preference, not the merchant's) | Fix the customer preference | — |

**Rate limits and quotas.** Reminders are bounded by the reminder policy: cooldown, a maximum per 30 days, and quiet hours 21:00–09:00 (Phase 12). Cost is watched in COST_OBSERVABILITY.md.

**Verification:**
- backlog < 50;
- circuit closed;
- `sent` rate back to normal;
- delivery receipts arriving (once a provider exists).
