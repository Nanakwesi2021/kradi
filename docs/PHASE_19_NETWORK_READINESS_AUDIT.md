# Phase 19: network readiness audit

**Date:** 2026-10-06. **Scope:** the working tree (Phase 18, uncommitted, on top of `398da93`). This audit is read from the code, not the previous reports.

## 1. What exists

| Capability | Code | State |
|---|---|---|
| **Customer identity** | `customers` (one row per verified phone, global) + `customer_accounts` (one private relationship per shop, unique `(shop, customer)`) | Built (Phase 1). A person is the same `customers` row everywhere. Each shop sees only its own `customer_accounts` row |
| Customer portal | `domain/portal.ts`, `/c` | Built. A customer signs in by OTP and sees **only** the accounts attached to their verified phone, across all shops. This is already portable identity, read-only |
| Adding a customer | `domain/customers.ts` `createCustomer` | Built. Duplicate check is **per shop only**. The response never reveals whether the phone exists at another shop (no `language`, opt-out or history in `AccountSummary`). No cross-merchant oracle |
| Customer QR | `domain/qr.ts` | Built. 192-bit random token, hash stored, 5-minute TTL, single-use (atomic consume), bound to the issuing shop. An unknown QR and another shop's QR return the same error; 30 scans per user per minute |
| Staff and org invitations | `invitations` (Phase 13) | Built. Hashed token, expiry, status, issuer, audited. Kinds: shop staff, org member |
| Organizations, regions, multi-shop | `org/*` (Phase 13) | Built. Scope model in AUTHORIZATION_SCOPE_MODEL.md |
| Merchant API | `auth/api_keys.ts`, `/api/v1/*` (Phase 14/16) | Built. One shop per key, scopes `customers:read/write`, `payments:write`, `sales:write`; per-key and per-shop rate limits; manager role at most |
| Webhooks | `webhooks/engine.ts` | Built. Per-endpoint sealed secret, timestamped HMAC, SSRF guard, retries with backoff, dead letter, replay, allow-listed payload. Optional `partner_app_id` column (unused) |
| **Partner apps** | `partner_apps`, `merchant_partner_installations` | **Dead tables:** no code reads or writes them. No partner authentication, onboarding, review, sandbox or scopes exist |
| Referrals | `growth/referrals.ts`, `merchant_referral_codes`, `merchant_referrals` | Built (merchant → merchant). Checks: self-referral by merchant id, duplicate attribution, A↔B loop. Device fingerprint and IP subnet are **stored but never compared** |
| Marketing consent | `marketing_consents` | Built for marketing channels only (per user, channel, type) |
| Customer message preference | `customers.sms_opt_out` | Global, all shops |
| Exports | `admin/exports.ts` (admin jobs), `org/[orgId]/reports/export` (org reports) | Admin and org reports only. **No customer export; no merchant self-export of their own data** |
| Domain events (outbox) | `domain_events` | Built. Shop-scoped, versioned, correlation id |
| Rate limits | `resilience/rate-limit.ts` (DB-backed), `hitRateLimit` (auth) | Built |
| Anomaly rules | `intelligence/anomalies.ts` | 18 rules; none for invitations, directory or referral abuse |
| Billing | `subscription_plans`, `merchant_subscriptions`, entitlements (Phase 10/13) | Plans and entitlements; collection NOT BUILT (Phase 17 F10) |

## 2. Findings

| # | Finding | Severity | Phase 19 action |
|---|---|---|---|
| N1 | No customer-controlled way to connect to a new merchant. Today a merchant adds the customer's phone; the customer has no say and no record of what was shared | P2 (privacy/product) | Consent-based connection: merchant QR or link → customer verifies (OTP session) → sees what is shared → confirms → connection + consent + empty account |
| N2 | No consent model beyond marketing; the only customer control is a global SMS opt-out | P2 | Per-purpose, per-recipient consent with categories, expiry, revocation and an immutable history |
| N3 | Revoking a relationship is impossible: a customer cannot stop one shop from messaging them without opting out of every shop | P2 | Revoking contact sharing for one shop stops that shop's messages at send time; financial history untouched |
| N4 | Partner tables exist but are dead; no partner authentication | P2 (unfinished surface) | Partner lifecycle, review, secret shown once, token exchange, installation per shop with scopes, read-only partner API, minimal webhooks, sandbox |
| N5 | Partner webhooks would receive the full allow-listed payload (amounts, balances) | P2 | Partner endpoints receive ids only (`event_id`, type, resource id, shop, time) |
| N6 | No public merchant profile or directory | — (feature) | Opt-in public profile, approximate location (city, area), indexable only when chosen; rate-limited search |
| N7 | No customer or merchant self-export | P2 (portability) | Authenticated, scoped, audited, rate-limited JSON exports |
| N8 | No record of who accessed shared data, for what purpose | P2 | `network_access_log` (append-only) on every partner read and every connection |
| N9 | Referral device and subnet stored but unused | P3 | Anomaly signal on shared device or subnet (review, not rejection) |
| N10 | No abuse signals for invitations, connection probing or directory scraping | P3 | Anomaly rules + rate limits |
| N11 | `customers.preferred_locale` is shared across shops (first shop sets it) | P3 (the shop cannot read it; not an oracle) | Documented |
| N12 | Global `sms_opt_out` is visible to a shop indirectly (a reminder shows "opted out") | P3 (the customer's own choice) | Documented in NETWORK_PRIVACY_MODEL.md |

## 3. Security and privacy gaps found by reading

| Probe | Result |
|---|---|
| Can Shop B learn that a phone is a KREDI customer elsewhere? | **No** via `createCustomer` (per-shop check, identical response) or QR (identical errors). Indirect only through a reminder skipped for a global opt-out (N12) |
| Can Shop B read Shop A's account? | No: every query is keyed by `ctx.shop.id`; composite FK binds ledger rows to their account's shop (VERIFIED in Phase 13/16/18) |
| API key outside its shop | No (Phase 16, VERIFIED) |
| Customer reading another customer | No: the portal is keyed by the verified phone (VERIFIED, Phase 4) |
| Any "list all customers" or graph endpoint | None exists |

## 4. Customer identity decision (§9)

**Keep the existing model; add no new global identity.** `customers` is already the privacy-preserving network identity:
- one person per verified phone;
- no profile beyond preferences;
- shops see only their own relationship row.

A connection links that identity to a new shop **without** carrying anything from other shops (no balance, history, notes or names given by other merchants).

## 5. Network graph decision (§52)

**No separate graph store.** The relationships already are rows:

| Edge | Rows |
|---|---|
| customer ↔ shop | `customer_accounts`, `network_connections` |
| shop ↔ partner | installations |
| shop ↔ organization | `shops.merchant_id` |

These are queried only through authorized domain functions. A graph database would add a second source of truth and a traversal surface with no product need.
