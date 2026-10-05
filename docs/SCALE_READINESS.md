# Scale readiness (Phase 13 §56–§60, §77)

## Measurements (measured, not estimated)

`PERF=1 npx vitest run tests/phase13/perf.test.ts` → `docs/perf/phase13-organizations.json`. One organization, 20 customers per shop, 10 ledger rows per customer, bulk-loaded chain-valid, sampled accounts reconciled before timing. PGlite (WASM Postgres, in process) on a developer laptop: compare relatively, not as production SLOs. Median of 3–5 runs after warm-up.

| Operation | 1 shop (200 rows) | 10 shops (2 k) | 100 shops (20 k) | 1 000 shops (200 k) |
|---|---|---|---|---|
| Shop switcher list | 1.9 ms | 1.7 ms | 3.8 ms | 19.3 ms |
| Merchant context (every merchant request) | 2.1 ms | 2.9 ms | 5.2 ms | 6.9 ms |
| Organization scope resolution | 1.2 ms | 1.0 ms | 1.1 ms | 1.0 ms |
| Organization report, 30 days, all shops | 10.4 ms | 17.2 ms | 93.7 ms | **820.6 ms** |
| Organization report, one shop | 11.0 ms | 11.1 ms | 10.9 ms | 21.4 ms |
| Organization audit view | 4.2 ms | 7.6 ms | 10.0 ms | 28.7 ms |
| Scoped customer search (one shop) | 2.6 ms | 2.5 ms | 2.7 ms | 1.9 ms |

Phase 12 (one shop, 10 k rows): docs/perf/phase12-intelligence.json. Phase 4 scale: docs/perf/phase4-scale.json.

**Bottleneck:** the organization-wide report scans every ledger row of the period (linear in rows). It was 1 296 ms at 1 000 shops before replacing four correlated "not reversed" subqueries with one anti-join (now 821 ms; totals still checked exact). The 1 000-shop report also sums 200 k rows in the browser's request path.

**Threshold and next step:** below ~100 shops per organization the report is < 100 ms. Above that, add a daily per-shop aggregate table maintained in the same transaction as the ledger insert (or rebuilt nightly and reconciled against the ledger), and read the period from it. Not built now: no organization has more than a handful of shops.

## Indexes (reviewed against the Phase 13 queries)

| Query | Index used |
|---|---|
| Shops of an organization / region | `shops_merchant_region_idx (merchant_id, region_id)` (new) |
| Memberships of a user | `staff_user_idx`, `org_members_user_idx (user_id, status)` (new) |
| Org membership lookup | `org_members_merchant_user_uq` (new) |
| Ledger by shop and period | `ledger_shop_created_idx (shop_id, created_at, id)` (existing) |
| Balances / customers per shop | `accounts_shop_balance_idx`, `accounts_shop_activity_idx` (existing) |
| Audit by shop | `audit_shop_created_idx` (existing) |
| Invitations by organization | `invitations_merchant_status_idx` (new) |

No index was added "just in case": every new one serves a query above.

## Partitioning (§58)

Not implemented. Current scale: pilot (tens of shops). The ledger is append-only with `(shop_id, created_at)` access, which partitions naturally by `created_at` range (monthly) when a single table approaches ~100–200 M rows or vacuum/index maintenance windows become a problem. Migration path: create a partitioned `ledger_transactions_p` with identical constraints and triggers, copy in batches by month with reconciliation per batch, swap names in a maintenance window; composite unique keys must include the partition key (`created_at`), which affects `reference` and `client_operation_id` uniqueness — needs an ADR before doing it.

## Caching (§59–§60)

No caching was added. Permissions, memberships and active shop are read per request (1–7 ms measured); caching them would delay revocation. Plan limits are read only on growth actions. Balances are never cached outside `customer_accounts.balance_minor`, which the ledger service writes in the same transaction as the ledger row. If caching becomes necessary, invalidate on: staff status/role change, org member change, transfer, offboarding, plan change.

## Observability (§76)

Audit actions for every organization event (`org.*`, `shop.switched`, `sync.shop_mismatch`, `admin.subscription_changed`, `admin.plan_changed`). Cross-scope attempts are audited as `org.denied` (with reason `not_member` / `out_of_scope` / `role`) and `sync.shop_mismatch`. Anomaly rule `cross_scope_attempts` (≥ 5 refused cross-scope requests by one person in an hour, severity high) raises a review alert in the Intelligence Center; tested in `tests/phase13/security.test.ts`.
