# Partner data contracts (Phase 19)

A partner receives exactly the fields below, for one shop (its installation), within its effective scopes. Anything not listed is not returned. Field lists are the `select` lists in `src/server/network/partners.ts`.

| Endpoint | Scope | Fields | Never included |
|---|---|---|---|
| `GET /api/partner/v1/shop` | `shop:read` | id, name, area, timezone, currency, sandbox | Owner, phone, address line, plan, billing |
| `GET /api/partner/v1/customers` | `customer:read` | account id, display name (as the shop typed it), status, created at; cursor pagination, ≤100 per page | Phone, global customer id, balance, credit limit, notes, other shops, customers who withdrew sharing |
| `GET /api/partner/v1/transactions` | `transaction:read` | id, account id, type, amount, currency, reference, reversed id, created at; default last 30 days, ≤200 per page | Balance after, actor, device, notes, other shops |
| `GET /api/partner/v1/reports` | `report:read` | per day and type (credit/payment): count, total; 30 days | Per-customer figures |
| `POST /api/partner/v1/webhooks` | `webhook:receive` | registers one endpoint for this shop | — |
| Webhook delivery | `webhook:receive` | `id`, `type`, `version`, `shopId`, `objectId`, `createdAt` (`partnerPayload`) | Amounts, balances, names, phones |

## Rules

- **Minimisation:** a partner must fetch details with a read scope after a webhook; the webhook itself carries ids only, so a leaked endpoint log leaks no money or names (VERIFIED, "partner webhooks: ids only").
- **Retention:** the partner declares `retention_days` at application; it is part of the security review (`data_retention`). KREDI cannot enforce deletion on the partner's side: contractual, REQUIRES_LEGAL_REVIEW.
- **Access log:** every read writes `network_access_log` (partner, shop, resource, row count, scope, purpose, request id). Immutable.
- **Rate limits:** token issuance 30/min per client; API 120/min per token.
- **Sandbox:** a partner in `sandbox` gets one synthetic shop (`is_sandbox = true`) with `+212000…` phones that never receive messages (`sandbox_shop` skip). Sandbox tokens cannot reach production shops (VERIFIED).
- **Versioning:** payload version is the engine's `WEBHOOK_PAYLOAD_VERSION`; breaking changes need a new version and partner notice.
