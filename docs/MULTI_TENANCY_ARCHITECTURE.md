# Multi-tenancy architecture (Phase 13)

## Before Phase 13 (audited 2026-10-05)

| Concept | Table | Notes |
|---|---|---|
| Tenant | `merchants` | One per onboarding; `owner_user_id`; lifecycle status (Phase 7) |
| Shop | `shops.merchant_id` | Already many-to-one in the schema, but onboarding allowed **one shop per person** |
| Staff | `staff_members (shop_id, user_id, role)` | Role per shop: owner / manager / staff |
| Customer (person) | `customers (phone)` | Global, **no name, no shop data** |
| Customer relationship | `customer_accounts (shop_id, customer_id)` | Name, balance, limit per shop |
| Ledger | `ledger_transactions.shop_id` + composite FK `(account_id, shop_id)` | A row can only reference an account of its own shop |
| Shop context | `loadMerchantContext` | First active staff membership; never from the client |
| Platform admin | `platform_admins` (7 roles, Phase 7) | Separate console |

Financial boundary: the shop. Every money query filters `shop_id = ctx.shop.id`; the database binds each ledger row to an account of the same shop.

## After Phase 13

```
PLATFORM (platform_admins, Phase 7 roles + billing.manage)
  └─ ORGANIZATION = merchants row  (organization_members: org_owner | org_admin | org_finance)
       ├─ REGION  (regions; regional_manager scoped to one region)
       │    └─ SHOP (shops.region_id, optional)
       └─ SHOP (staff_members: owner | manager | staff)  ← operating role, unchanged
            └─ CUSTOMER ACCOUNT → LEDGER (unchanged)
```

No new tenant table was introduced: `merchants` already was the organization (ADR-059). Changes are additive (migration `0013_phase13_organizations.sql`): `regions`, `organization_members`, `invitations`, `shops.region_id`, `sessions.active_shop_id`, `sync_devices.status`, plan limits, and `merchants.country/currency` fixed to MA/MAD by CHECK.

## Request evaluation

| Layer | Where |
|---|---|
| Authentication | `actorFromToken` (session, user status) |
| Organization membership + role | `orgContext` → `requireOrgPermission` (denials audited as `org.denied`) |
| Scope (organization / region) | `scopedShops`, `requireShopInScope`, `requireRegionInScope` (outside scope = NOT_FOUND) |
| Shop operation | `loadMerchantContext` (active staff membership; active shop re-validated each request) → `requirePermission` (staff role) |
| Resource ownership | Every query filters by the resolved shop/organization; composite FKs in the database |
| Financial integrity | Ledger service + database triggers (unchanged) |
| Audit | `writeAudit` (immutable) |

The frontend hides what a role cannot use; it is never the check. Every case above is tested at the API level (`tests/phase13/security.test.ts`).
