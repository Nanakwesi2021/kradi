# Commerce automation engine (Phase 20 §55–§57, §88, §94)

Code: `src/server/commerce/automation.ts`; runs in the background `commerce` job (every 5 min), never in a request.

## Catalogue (closed)

| Trigger | Source |
|---|---|
| `low_stock` | `LowStockDetected` (daily scan, per product) |
| `sale_completed` | `SaleCompleted` (condition: minimum total) |
| `purchase_received` | `PurchaseReceived` |
| `new_customer` | `CustomerCreated` |
| `payment_completed` | `PaymentPosted` |
| `large_outstanding_balance` | `BalanceUpdated` (condition: minimum balance, required) |
| `customer_inactive` | scheduled scan (default 60 days, keyed per customer per month) |
| Subscription issue | NOT BUILT (billing collection does not exist) |

| Action | Effect |
|---|---|
| `create_task`, `notify_team`, `request_approval`, `recommend_reorder` | one `commerce_tasks` row (task, alert, approval request, recommendation) |

No action spends money, orders, changes stock, a price, a limit, a balance or a record, or messages a customer. A person acts on a task through the normal authorized screens (AI/automation → review → deterministic service → audit, §94). Static test: the automation module imports no commerce or financial writer.

## Safety (§56–§57)

Every automation: trigger, conditions, action, shop scope, owner, status (`active | paused | disabled | failed`), execution history, rate limit (`max_runs_per_hour`, default 20).

| Protection | Mechanism | Evidence |
|---|---|---|
| Deduplication | unique (automation, event key, attempt) | VERIFIED (re-scan creates nothing) |
| Loop detection | events whose correlation id starts with `automation:` are skipped | VERIFIED (crafted event → `skipped: loop`) |
| Maximum depth | events carrying `automationDepth ≥ 3` are skipped | VERIFIED |
| Rate limit | successful runs in the last hour ≥ limit → `skipped: rate_limited` | VERIFIED |
| Failure | each failure recorded; 5 in a row → status `failed` (visible to admins) | code reading; UNVERIFIED by test |
| Retry | failed runs retried after 5 min, up to 3 attempts, while active | code reading; UNVERIFIED by test |
| Kill switches | pause per automation; feature deactivation; `commerce_enterprise` flag | VERIFIED (paused → no run) |

## Observability (§88)

`automation_runs` (immutable): automation, trigger, scope (shop), input event key, correlation, depth, status, result (task id), error, duration, attempt, time. Admin overview: failed automations and run counts by status (24 h).

## Cursor

`automation_cursors('main')` keeps the last processed outbox event (time, id); index `events_created_id_idx` on `domain_events(created_at, id)` (added by 0019). First run looks back 24 h.
