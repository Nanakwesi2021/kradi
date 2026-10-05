# Authorization: role × scope (Phase 13 §12–§14)

A request is allowed only when the **role** has the permission **and** the target is inside the **scope**.

| Principal | Role source | Scope source |
|---|---|---|
| Platform admin | `platform_admins.role` | platform (Phase 7 matrix in `src/server/admin/rbac.ts`) |
| Organization member | `organization_members.role` | `merchant_id` (+ `region_id` for regional_manager) |
| Shop staff | `staff_members.role` | `shop_id` |

## Organization permission matrix (`src/server/org/scope.ts`)

| Permission | org_owner | org_admin | regional_manager | org_finance |
|---|---|---|---|---|
| org.view | ✓ | ✓ | ✓ (region) | ✓ |
| org.reports | ✓ | ✓ | ✓ (region) | ✓ |
| org.manage_shops | ✓ | ✓ | | |
| org.manage_regions | ✓ | ✓ | | |
| org.manage_staff | ✓ | ✓ (not admins/owner) | | |
| org.view_billing | ✓ | | | ✓ |
| org.view_audit | ✓ | ✓ | | |
| org.settings | ✓ | ✓ | | |

## Client-provided identifiers

- Organization id in the URL: only a **choice among the caller's own memberships**; anything else → 404 + `org.denied` audit.
- Shop / region ids in filters or bodies: `requireShopInScope` / `requireRegionInScope` → 404 outside the scope (no existence oracle).
- Shop context for operations: the session's `active_shop_id`, honoured only while the user is active staff there; never a request parameter.
- Sync requests: `shopId` must equal the session's shop (see MULTI_SHOP_ARCHITECTURE.md).

## Escalation guards

- Invitations fix role and scope; the accept endpoint takes only the token (extra fields → 422); only the invited phone can accept; single use; 7 days; token stored as SHA-256.
- `org_admin` cannot invite or remove an `org_admin`; nobody can invite an `org_owner` (DB CHECK on `invitations`); the owner cannot be offboarded or transferred.
- Platform `billing.manage` (finance_admin, platform_owner) requires step-up.

## Revocation (§17–§18, §60)

| Event | Effect |
|---|---|
| Removed from a shop (shop owner or organization) | membership suspended, that shop's devices revoked, active shop cleared |
| Removed from the organization | all its shop memberships + org role suspended, devices revoked, **all sessions revoked** |
| Transferred | old membership suspended, old shop's devices revoked, new membership active |

Permissions are not cached: each request reads memberships (measured 1–6 ms, SCALE_READINESS.md), so a change applies on the next request.
