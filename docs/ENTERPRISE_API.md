# Enterprise API (Phase 13 §52–§55)

## Implemented (first-party, session-authenticated)

| Endpoint | Permission |
|---|---|
| `GET /api/org` | own memberships |
| `GET /api/org/:orgId/dashboard` | org.view |
| `GET /api/org/:orgId/reports?period&regionId&shopId` | org.reports (scope-checked filters) |
| `GET /api/org/:orgId/reports/export?period` | org.reports; CSV of per-shop aggregates, no PII; 10/hour/user; audited `org.report_exported` |
| `POST /api/org/:orgId/shops` | org.manage_shops + plan |
| `PATCH /api/org/:orgId/shops/:shopId/region` | org.manage_regions |
| `POST /api/org/:orgId/regions` | org.manage_regions + plan |
| `GET /api/org/:orgId/staff` | org.view |
| `POST /api/org/:orgId/invitations`, `DELETE …/:id` | org.manage_staff + plan |
| `POST /api/org/:orgId/staff/:staffId/transfer` | org.manage_staff |
| `POST /api/org/:orgId/members/:userId/offboard` | org.manage_staff |
| `GET /api/org/:orgId/billing` | org.view_billing |
| `GET /api/org/:orgId/audit` | org.view_audit |
| `GET /api/me/shops`, `POST /api/me/active-shop`, `POST /api/invitations/accept` | the signed-in person |

All go through the common route wrapper (CSRF origin check, session, schema validation, stable error codes, request id).

## Public API v1 (Phase 14, rebuilt in Phase 16)

Machine access with per-shop API keys (`Authorization: Bearer kr_live_…`). Keys are created and revoked by the shop owner (More → Developers → API keys, or `POST /api/m/developers/keys`, `POST …/keys/:id/revoke`).

| Endpoint | Scope | Notes |
|---|---|---|
| `GET /api/v1/customers?q&filter&cursor` | `customers:read` | The key's shop only; cursor-paginated, bounded page |
| `POST /api/v1/customers` | `customers:write` | Same validation and audit as the app |
| `POST /api/v1/accounts/:id/payments` | `payments:write` | Ledger path: `operationId` mandatory; a replay returns the original (`status: "replayed"`) |
| `POST /api/v1/sales` | `sales:write` | Cash sale, idempotent on `operationId` |

**Rules:**
- A key acts in **one shop**, with the *manager* role at most. It is honoured only on `/api/v1` routes declaring a scope it holds.
- A key never grants portal, organization or admin access.
- A key stops working when its creator is no longer an active owner of the shop.
- **Storage:** only the SHA-256 of the key is stored; the key is shown once.
- **Limits:** 120 requests/min per key and 600/min per shop, shared across instances. A refusal returns 429 with `Retry-After`.
- **CSRF:** Bearer requests are exempt, because the key is never sent automatically by a browser.

**Outbound webhooks** (`/api/m/developers/webhooks`): per-shop HTTPS endpoints. The contract is in WEBHOOK_RUNBOOK.md:
- signature `X-Kredi-Signature: t=…,v1=HMAC-SHA256(secret, "t.body")`;
- event id for de-duplication;
- at-least-once delivery with backoff, dead letter, retry and replay;
- an allow-listed payload with no names or phone numbers.

## Not implemented

- Organization-level keys (one key across shops) and OAuth partner apps (`partner_apps` tables exist, no flow).
- No public API exposes customer-level personal data beyond the key's own shop.
