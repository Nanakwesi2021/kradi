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

## Not implemented (by decision)

- **API keys** for machine access: **NOT IMPLEMENTED**. Design when needed: `api_keys (id, merchant_id, prefix, secret_hash, scopes[], created_by, expires_at, revoked_at, last_used_at)`; secret shown once; scopes reuse `OrgPermission` + shop/region scope; per-key rate limits; every call audited; versioned path `/api/v1/…`. No endpoint exists, so there is nothing to abuse today.
- **Outbound webhooks**: **NOT IMPLEMENTED**. Design: per-organization endpoints, HMAC-SHA256 signature with a per-endpoint secret, event id for idempotency, bounded retries with backoff (reuse the notification retry model), payloads with ids and amounts only, no customer phone numbers.
- No public API exposes customer-level data.
