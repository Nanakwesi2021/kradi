# Network event architecture (Phase 19)

## Events (outbox, `domain_events`)

| Type | Emitted by | Aggregate | Payload | Webhook |
|---|---|---|---|---|
| `NetworkConnectionCreated` | `acceptInvitation` (same transaction as account, consent, connection) | customer account id | `accountId`, `status: accepted` | merchant hooks: allow-listed payload; partner hooks: ids only |
| `NetworkConnectionRevoked` | `revokeShopSharing` | customer account id | `accountId`, `status: revoked` | as above |

Events are shop-scoped, versioned and carry the correlation id, as every outbox event. They are written in the same transaction as the state change, so an event never exists without its change and vice versa.

## Non-events (audit only)

Membership, profile, invitation, partner lifecycle and export actions are audited (`network.*` actions) but do not emit outbox events: no consumer needs them, and emitting partner lifecycle events to shops would leak partner state.

## Partner delivery

`enqueueWebhooksForEvent` delivers to a partner endpoint only while its installation is `active` **and** holds `webhook:receive` (checked at enqueue). The partner request body is `partnerPayload`: `id`, `type`, `version`, `shopId`, `objectId`, `createdAt`. Signing, retries, dead letter and SSRF protections are the existing engine's.

## Consumers that must not exist

No event triggers a ledger write, an AI action or a cross-shop lookup.
