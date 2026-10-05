# Webhook and API key runbook (Phase 16 §28–§30, §58)

## Outbound webhooks

**Contract with merchants** (also for docs/ENTERPRISE_API.md):

| Item | Detail |
|---|---|
| Request | `POST` JSON to the merchant's HTTPS URL |
| Headers | `X-Kredi-Event`, `X-Kredi-Event-Id`, `X-Kredi-Delivery`, `traceparent`, and `X-Kredi-Signature: t=<unix>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>` |
| Verification | Recompute the signature with the secret (shown once at creation), compare in constant time, and reject a `t` older than 5 minutes |
| Delivery semantics | At least once, not ordered. De-duplicate on `X-Kredi-Event-Id`. Answer 2xx within 10 s; do slow work asynchronously |
| Events | `CreditPosted`, `PaymentPosted`, `TransactionReversed`, `CustomerCreated`, `DigitalPaymentSucceeded`, `DigitalPaymentFailed`, `PaymentRefunded` |
| Payload | Version 1: `{ id, type, version, shopId, objectId, createdAt, data }`, where `data` is an allow-list of amount/balance/reference/id fields (no names, phone numbers or free text) |

| Symptom | Diagnosis | Safe action | Dangerous action |
|---|---|---|---|
| Endpoint `failing` (10 consecutive failures) | Developers page (merchant) or `/api/admin/outbound-webhooks` (dead letters with host, last error, status) | Tell the merchant; deliveries are paced (≥ 15 min) and kept | Deleting deliveries |
| Dead letters | `last_error`: `http_4xx/5xx`, `timeout`, `private_address`, `webhook url refused: …` | After the merchant fixes the endpoint: retry (`POST /api/m/developers/deliveries/:id/retry {mode:"retry"}`, or admin `/api/admin/outbound-webhooks/:id`) | Replaying many deliveries at once without asking the merchant (they must de-duplicate) |
| `private_address` | The endpoint's DNS points to a private, loopback or link-local address | Nothing: SSRF protection working. Tell the merchant to use a public endpoint | Setting `KREDI_WEBHOOK_ALLOW_PRIVATE` (ignored in production anyway) |
| Secret leaked | Merchant report | Pause the webhook (`PATCH … {status:"disabled"}`) and create a new one with a new secret | Showing or sending the old secret: it is sealed and never displayed again |

- **Residual risk (P2):** DNS rebinding between the address check and the connection. Mitigation to add: pin the connection to the vetted IP (custom agent). Until then, the risk is limited by HTTPS certificate validation (an internal service would need a certificate valid for the merchant's hostname).
- **Retention:** delivered rows are purged after 90 days; dead letters are kept until reviewed.

## API keys (`/api/v1`)

- **Scope.** Each key belongs to one shop, has explicit scopes (`customers:read`, `customers:write`, `payments:write`, `sales:write`), acts as a *manager* at most, and stops working when its creator is no longer an active owner of the shop.
- **Storage.** Only the SHA-256 is stored; the key is shown once.
- **Limits.** 120 requests/min per key and 600/min per shop (shared across instances). A refusal returns 429 with `Retry-After`.

| Symptom | Diagnosis | Action |
|---|---|---|
| 401 `reason=api_key` | Revoked, expired, wrong key, or the creator lost the owner role | Owner creates a new key |
| 403 `api_scope` | Key lacks the scope | New key with the scope (scopes are immutable) |
| 429 | Integration over its budget | Integration backs off on `Retry-After`; raise `KREDI_LIMIT_API_KEY` only after review |
| Key leaked | — | Owner revokes it (Developers → API keys → Revoke). It takes effect on the next request (no cache) |
