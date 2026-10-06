# Financial event architecture (Phase 17 §12–§13, §43)

## The outbox

Every financial event is a row in `domain_events`, written by `emit()` (`src/server/domain/events.ts`).
- The row is written **in the same database transaction** as the change it describes. So an event exists if and only if the change committed.
- There is no in-memory bus and no "publish after commit" step that a crash could skip.
- Consumers read `domain_events` later, so the financial write never waits for them.

**Envelope** (Phase 16 §28):
- `id`, `type`, `version` (`EVENT_SCHEMA_VERSION`);
- `shop_id` (tenant), `aggregate_type`, `aggregate_id`, `payload`, `created_at`;
- `correlation_id` (the request id), `trace_id`;
- dispatch state: `published_at`, `dispatch_attempts`, `dispatch_error`.

## Delivery guarantees

| Hop | Guarantee | How |
|---|---|---|
| Change → event | **Exactly once** | Same transaction; the change's own idempotency (operation id, dedupe key, idempotency record) prevents a second change, so it also prevents a second event |
| Event → consumer (notifications, webhooks, analytics) | **At least once** | The dispatcher (`domain/notifications.ts`) processes unpublished rows oldest first. Each event runs in a savepoint and `published_at` is set only on success. A failure increments `dispatch_attempts`. After `MAX_DISPATCH_ATTEMPTS` the event is dead-lettered: kept, logged `event.dispatch_failed deadLetter=true`, and shown on health |
| Consumer effect | **Effectively once** | Consumers are idempotent: notifications are unique per (event, channel) and webhook deliveries per (event, endpoint) |

**No financial truth is derived from events.** Balances, payment state, refunds, settlements and the journal are read from their own tables. Events are notifications and evidence, so a lost or late event can delay a message but cannot change a number.

## Financial event types

| Type | Emitted by | Aggregate | When |
|---|---|---|---|
| `CreditPosted`, `PaymentPosted`, `TransactionReversed`, `BalanceUpdated` | ledger service | `ledger_transaction` / `customer_account` | Domain A write committed |
| `CreditLimitReached` / `Exceeded` / `Changed` | ledger / accounts | `customer_account` | — |
| `PaymentStatusChanged`, `DigitalPaymentSucceeded`, `DigitalPaymentFailed` | `applyProviderState` | `payment` | Verified provider state applied |
| `PaymentRefunded` | `completeRefund` | `payment` | Provider confirmed the refund and the reversal was posted |
| **`ReconciliationExceptionCreated`** | `openException` | `payment` or `reconciliation_exception` | New exception (deduplicated: a re-run emits nothing) |
| **`SettlementRecorded`** | `importSettlement` | `settlement_batch` | One per shop present in an imported batch, with that shop's net |
| **`SettlementCompleted`** | `postSettlementJournal` | `settlement_batch` | Payout journal entry created for a merchant (batch `settled`) |

Exception and settlement events carry references (`RCX-…`, `STB-…`) and amounts. They never carry provider credentials, card data or personal data beyond the ids already in the row.

## Ordering

- Events are dispatched in `created_at` order.
- Consumers must not rely on cross-aggregate ordering. Each payload is self-contained, and a consumer that needs current state reads it.

## Correlation (§43)

One request id runs through the request log, `audit_logs.request_id`, `domain_events.correlation_id`, webhook deliveries, `settlement_batches.correlation_id` and job runs. The money trace (`/api/admin/finance/trace?q=…`) joins:

```text
payment ─ attempts ─ provider events/webhooks ─ ledger row ─ refunds ─ ledger reversal
        ─ provider statement line ─ reconciliation match/exception ─ settlement item ─ batch
        ─ journal entries (capture, fee, payout, adjustment) ─ audit entries ─ domain events
```

The trace is read-only, needs `finance.view`, and is itself audited.

## Evidence

- `tests/phase17/drill.test.ts` checks that the trace for one payment contains each stage.
- Phase 16 tests cover poison-event isolation and dead-lettering.
- **NOT_TESTED:** a dedicated test that `SettlementRecorded` is emitted once per shop. The Phase 17 suite passes with it in place (34/34), but no assertion targets it yet.
