# Network privacy model (Phase 19)

## Principle

A customer who exists at Shop A does **not** become visible to Shop B. The only way a shop learns about a person is that person confirming a connection, or the shop typing the person's phone itself (as before Phase 19).

## What crosses a boundary, and what never does

| Data | Shop that has the account | Another shop | Partner of the shop | Public | KREDI admin (network screens) |
|---|---|---|---|---|---|
| Name the customer typed when connecting | yes | no | display name (`customer:read`) | no | no |
| Phone | yes (receipts/reminders) | no | **no** | no | no |
| Balance, history, limits | own shop only | **never** | transactions only with `transaction:read`; never balance | never | no |
| Names/balances given by other shops | no | no | no | no | no |
| Merchant notes, risk signals, AI predictions | own shop | never | never | never | no |
| Shop public profile (name, category, city, area, hours, services) | — | if public | `shop:read` | if public + member | yes |
| That a person is a KREDI customer at all | — | **no oracle** | no | no | counts only |

## Controls

- **No cross-merchant oracle:** `createCustomer` checks duplicates per shop and returns the same shape whether or not the phone exists elsewhere; QR and invitation errors are generic (`NETWORK_INVITATION_INVALID`). VERIFIED.
- **Fresh account:** a connection creates a new, empty `customer_accounts` row; nothing is copied from other shops. VERIFIED.
- **Location minimisation:** profiles hold city and area only, never coordinates or an address line.
- **Indexing:** a profile is indexable by search engines only if the merchant opts in *and* it is public (DB check constraint). `robots` noindex otherwise.
- **Access log:** every partner read and every connection is logged; the customer sees accesses concerning them.
- **Small-cell suppression:** admin network metrics show `<5`.
- **Portability:** the customer export includes only their accounts, consents, connections and accesses; the merchant export only their shop.

## Known residual items

- **N11:** `customers.preferred_locale` is global; the first shop to set it sets it for all. A shop cannot *read* another shop's choice through any API, so it is not an oracle. P3, documented.
- **N12:** `customers.sms_opt_out` is global and is the customer's own choice. A shop can infer from a skipped reminder ("opted out") that the person opted out — not where else they are a customer. P3, documented.

## Prohibited (none exist; any proposal must be rejected)

Public credit scores; cross-merchant debt databases; public debt lists; merchant ranking based on customer debt; customer blacklists; an automatic lending marketplace.

## Legal

REQUIRES_LEGAL_REVIEW: CNDP declaration for the directory and partner processing; partner data processing agreements; consent texts.
