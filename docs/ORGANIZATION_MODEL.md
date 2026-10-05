# Organization model (Phase 13)

**Organization = the existing `merchants` row.** Every merchant is an organization of one shop; nothing changes for them (they never see enterprise screens unless they have more than one shop, another organization role, or a multi-shop plan).

| Field | Source |
|---|---|
| id | `merchants.id` (unchanged) |
| business / display name | `merchants.business_name` |
| status | `merchants.status`: `active` = ACTIVE; `suspended` / `restricted` = SUSPENDED (restricted: payments only); `deactivated` = ARCHIVED; plus `pending`, `rejected` (Phase 7) |
| country | `merchants.country` = `MA` (CHECK) |
| currency | `merchants.currency` = `MAD` (CHECK); `shops.currency` and the ledger are MAD (CHECKs) |
| billing account | the organization itself, through `merchant_subscriptions` |

## States and their effect

| State | Organization console | Shops | Money |
|---|---|---|---|
| ACTIVE | full | operate | normal |
| SUSPENDED (`suspended`) | read-only (every change refused: `organization_suspended`) | writes refused, offline operations refused and kept on device (Phase 7) | balances, ledger, audit untouched |
| RESTRICTED | read-only | payments only (debt can only go down) | unchanged |
| ARCHIVED (`deactivated`) / rejected | console refused | as suspended | kept for retention |

There is no organization deletion. Archival is a status change by a platform admin with step-up and reason (Phase 7). Financial and audit records are never deleted (ADR-064).

## Organization roles

| Role | Scope | Can |
|---|---|---|
| `org_owner` | organization | everything below + billing view + appoint/remove admins; one per organization (the merchant owner, backfilled) |
| `org_admin` | organization | add shops and regions, invite/transfer/remove staff (not admins, not the owner), reports, audit |
| `regional_manager` | one region | reports and staff list of the region's shops |
| `org_finance` | organization | reports and billing view; no changes |

`org_analytics`, `org_support`, `org_security` were not created: their boundaries would duplicate `org_finance` / platform roles (§75 "do not create unnecessary roles").

Organization roles do **not** operate shops. Recording credit or seeing a customer requires a staff membership in that shop.
