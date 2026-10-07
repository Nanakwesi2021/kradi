# Network consent architecture (Phase 19)

## Model

| Table | Role | Mutability |
|---|---|---|
| `network_consents` | One row per grant: customer, recipient (`shop` or `partner`) + id, purpose, categories, `consent_version`, source, status (`granted` / `revoked` / `expired`), granted/revoked/expiry time | Status may change; rows can never be deleted (trigger). At most one live grant per (customer, recipient, purpose) (partial unique index) |
| `network_consent_events` | Every grant, revocation and expiry, with actor and time | Immutable (`kredi_reject_mutation`) |

## Vocabulary (closed lists, `network/model.ts`)

- **Purpose:** `connect_merchant` only.
- **Categories implemented:** `identity_sharing` (the name the customer typed), `contact_sharing` (their phone, for receipts and reminders).
- **Considered and NOT implemented:** `profile_sharing`, `transaction_sharing` (never across merchants), `marketing` (stays in `marketing_consents`), `partner_access` (partners are authorized by the merchant per shop), `data_export` (the customer's own act), `network_discovery` (customers are never discoverable).
- **Version:** `network-consent/1`. A change to what is shared requires a new version and new consent; old grants keep their version.

## Flows

1. **Grant** happens only inside `acceptInvitation`, after the customer saw the preview listing what the shop will and will never receive.
2. **Revoke** (`revokeShopSharing` → `revokeConsent`) is the customer's own action. It records a revocation even if the account pre-dates the network (a shop that added the customer by hand), so a customer can stop *any* shop's messages.
3. **Effect of revoking `contact_sharing`:** `contactRevoked(db, phone, shopId)` is checked by the notification worker at send time; the message is skipped with reason `consent_revoked`. The customer account, balance and ledger are **not** touched: a debt is not erased by withdrawing consent, and the shop keeps its own legally required records. Partner reads exclude customers who revoked (`notRevoked`). VERIFIED ("revocation stops that shop's messages at send time...").
4. **Expiry:** `liveConsent` treats a past `expires_at` as expired and records the event. No current flow sets an expiry (connections are open-ended); the column exists for future purposes.

## Audit

Every grant/revocation writes an audit row (`network.connection_created`, `network.sharing_revoked`) and a consent event. The customer sees their own history in **My shops and sharing** and in their export.

## Legal status

REQUIRES_LEGAL_REVIEW: the consent texts (EN/FR/AR) and the decision that revoking contact sharing does not delete the shop's record of the debt must be reviewed against Law 09-08 (CNDP) before activation.
