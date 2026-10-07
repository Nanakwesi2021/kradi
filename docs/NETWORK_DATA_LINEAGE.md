# Network data lineage (Phase 19)

| Data | Origin | Stored in | Read by | Leaves KREDI via | Retention |
|---|---|---|---|---|---|
| Customer identity (phone) | OTP sign-in | `customers` | Own shops (receipts), the customer | SMS/WhatsApp provider (existing) | Account lifetime (DATA_RETENTION_POLICY.md) |
| Name given when connecting | Customer typed it in `/connect` | `customer_accounts.display_name` (new row for that shop) | That shop; its partners (`customer:read`) | Partner API | As the account |
| Consent | `acceptInvitation`, `revokeShopSharing` | `network_consents`, `network_consent_events` | The customer; audit | Customer export | Never deleted (legal proof) |
| Connection | `acceptInvitation` | `network_connections` | The customer; the shop (its own) | Customer and merchant exports | Never deleted (trigger) |
| Invitation | Merchant | `network_invitations` (token hashed) | The shop | QR / link | Expired by job; rows kept |
| Public profile | Merchant owner | `shop_public_profiles` | Anyone, if public | Directory, `/shops/[slug]`, search engines if indexable | Until changed; hidden on leaving |
| Partner app, review | Applicant, admin | `partner_apps`, `partner_status_events` | Admin | — | Kept |
| Installation | Merchant owner | `merchant_partner_installations` | The shop, admin, the partner (its own) | — | Kept, status revoked |
| Partner token | Token endpoint | `partner_access_tokens` (hashed) | `partnerFromRequest` | Partner | Purged 30 days after expiry |
| Partner read | Partner API | `network_access_log` | The customer (own), admin | — | Immutable; retention to be set with legal (REQUIRES_LEGAL_REVIEW) |
| Webhook to partner | Outbox event | `webhook_deliveries` (ids only) | Engine | Partner endpoint | Delivered rows 90 days |
| Network metrics | Aggregates on demand | not stored | Admin | — | — |

No network data flows into the ledger, billing, settlement, risk scores or AI features.
