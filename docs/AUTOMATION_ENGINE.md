# Automation engine (Phase 12 §8–§10)

## Reminder policy

One deterministic function decides every reminder, manual or automated: `evaluateReminder` → `decide(policy, facts)` in `src/server/intelligence/reminders.ts` (version `reminder-policy/1`). Same inputs, same answer. History is read from `notifications` (template `reminder`, not skipped), the table the sender writes, so there is no second counter.

| Block reason | Rule |
|---|---|
| `nothing_owed` | balance ≤ 0 |
| `account_not_active` | account paused/closed |
| `shop_messages_off` | shop rule "notify customers" off |
| `customer_opted_out` | the customer turned SMS off |
| `cooldown` | last reminder < `cooldownHours` ago (min 24 h, default 72 h) |
| `max_reached` | ≥ `maxPer30Days` in 30 days (1–6, default 3) |
| `quiet_hours` | shop-local hour in [start, end) (default 21:00–09:00; can wrap midnight) |
| `recent_payment` (automated only) | paid less than `minDaysSinceLastPayment` days ago (default 7) |
| `automation_off` (automated only) | the shop has not opted in |

Bounds are checked in the API schema, in `updateReminderPolicy`, and by a database CHECK. Policy changes are audited (`intelligence.reminder_policy_updated`).

**Since Phase 12 the manual "Reminder" button obeys the same policy.** A refusal is explained to the merchant ("Reminder not possible now: a reminder was sent recently") and audited (`intelligence.reminder_blocked`). An account row lock stops two taps passing the cooldown together.

## Automated reminders

Flag `automated_reminders` (default **off**) **and** the shop's opt-in (`More → Reminders`, owner only).

```
active shop opted in → candidates (owing, active; oldest payment first; ≤ 200)
  → per account, inside a transaction with the account locked:
      evaluateReminder(automated) → blocked? count the reason, stop
      → enqueueNotification (existing outbox; recipient language; consent re-checked at delivery)
      → audit intelligence.automated_reminder_queued (facts + policy version)
  → at most 20 per shop per run
→ delivery, retries (bounded), receipts: existing notification worker
```

Re-running is safe: the cooldown blocks a second message (tested). No loop: one run only queues; delivery never enqueues reminders. Reminders never move money (tested with a money fingerprint).
