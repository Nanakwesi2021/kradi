# Product events and metrics (Phase 4 §52–53)

Analytics answer "is KREDI faster and easier than the notebook?". They are not the audit log: who did what to whose money stays in `audit_logs`.

## What is recorded

Table `product_events` (`name`, `shop_id`, `role`, `props`, `created_at`). Writes go through `track()` in `src/server/domain/analytics.ts`, which:

- accepts only allow-listed event names;
- keeps only allow-listed property names (`flow`, `ms`, `taps`, `channel`, `source`, `over_limit`, `reason`, `replacement`, `operations`, `rejected`, `template`, `attempts`, `code`, `similar_confirmed`, `with_notes`, `replayed`);
- keeps only booleans, integers from 0 to 86 400 000 and short lowercase tokens.

So a phone number, a name, an amount, an OTP or free text cannot be stored, even by mistake (tested in `tests/phase4/security.test.ts`). A failed analytics write never fails the user's action.

| Event | Emitted by | Properties |
|---|---|---|
| `customer_created` | server, after commit | `similar_confirmed`, `with_notes` |
| `customer_viewed` | server, customer profile page | none |
| `credit_posted`, `payment_posted` | server, after commit (not on replay) | `source` (merchant_app / offline_sync), `over_limit` |
| `transaction_reversed` | server | `reason`, `replacement` |
| `qr_scan_completed`, `qr_scan_failed` | server | `code` on failure |
| `sync_completed`, `sync_failed` | server, `/api/sync` | `operations`, `rejected` |
| `notification_sent`, `notification_failed` | delivery worker | `template`, `attempts` |
| `flow_completed` | phone (`/api/events`) | `flow` (credit, payment, create_customer), `ms`, `replayed`, `similar_confirmed` |
| `receipt_shared` | phone / server | `channel` (whatsapp, sms, native, download) |
| `offline_transaction_queued`, `qr_scan_started`, `flow_abandoned` | phone | `flow` |

Client events are sent only when the phone is online; offline volume is measured from the ledger instead (below).

## Metrics (SQL on PostgreSQL)

```sql
-- Time to record credit / payment / create customer (median ms, last 30 days)
select props->>'flow' as flow, percentile_cont(0.5) within group (order by (props->>'ms')::int) as median_ms, count(*)
from product_events
where name = 'flow_completed' and props ? 'ms' and created_at > now() - interval '30 days'
group by 1;

-- Offline transaction rate (share of ledger rows that arrived through sync)
select avg((source = 'offline_sync')::int) from ledger_transactions
where type in ('credit','payment') and created_at > now() - interval '30 days';

-- Sync failure rate (operations refused by a business rule / sent)
select sum((props->>'rejected')::int)::float / nullif(sum((props->>'operations')::int), 0)
from product_events where name in ('sync_completed','sync_failed');

-- Failed transaction rate (business rejections / attempts), from the audit log
select count(*) filter (where action = 'transaction.rejected')::float
     / nullif(count(*) filter (where action in ('credit.posted','payment.recorded','transaction.rejected')), 0)
from audit_logs where created_at > now() - interval '30 days';

-- Notification delivery rate (only provider-confirmed deliveries count as delivered)
select status, count(*) from notifications where created_at > now() - interval '30 days' group by status;

-- Customer onboarding completion: customers who have signed in at least once
select count(distinct c.id) filter (where u.id is not null)::float / count(distinct c.id)
from customers c left join users u on u.phone = c.phone;
```

"Transaction completion rate" (started vs completed) needs `flow_abandoned`, which is defined but not yet emitted by the screens; until then use completed flows against amount screens opened (Phase 5).
