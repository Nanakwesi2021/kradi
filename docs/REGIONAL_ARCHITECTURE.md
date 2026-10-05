# Regional architecture (Phase 13 §22–§23)

Regions are **optional** groupings inside one organization (`regions`, unique name per organization, plan limit `max_regions`). A shop has at most one region (`shops.region_id`, composite FK `(region_id, merchant_id)` so it cannot point to another organization's region).

A `regional_manager` is an organization member with `region_id` (CHECK: required for that role, forbidden otherwise; composite FK to the same organization). They see only the shops of that region in reports, staff lists and exports; other regions and shops answer 404.

## Reporting levels

`orgReport(ctx, { period, regionId?, shopId? })` returns per-shop rows, per-region totals and organization totals:

- per shop: credit given / repayments (posted, not reversed), reversals, outstanding (Σ account balances), customers owing, active customers (30 days), active staff, open support cases, "quiet" flag;
- region and organization totals are **sums of the shop rows returned** — they reconcile by construction and are checked against direct ledger SQL in tests (`financial-offline.test.ts › organization and regional totals`), including a reversal;
- periods: today / 7 / 30 days, each computed in the shop's own time zone.

Country (§48) is not a level: Morocco is the only country (`merchants.country = 'MA'`). Moroccan administrative regions are not imposed; organizations name their own regions.
