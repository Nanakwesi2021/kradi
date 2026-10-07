# Network authorization model (Phase 19)

Every network operation is authorized by the **existing** systems: sessions, RBAC (`rbac.ts`), shop scope (`MerchantContext`), the admin permission set (`authorizeAdmin`), and one new credential, the partner access token. There is no network-specific superuser and no route that walks the graph.

## Principals and what each may do

| Principal | Authenticated by | May | May never |
|---|---|---|---|
| Customer | OTP session (`route({ auth: "user" })`) | Preview and accept an invitation; list *their own* shops, consents and accesses; withdraw sharing; export their own data | See any other customer; see any shop's private data; see their name/balance at shop A from shop B |
| Merchant owner | Session + `shop.settings` permission | Join/leave the network; edit the public profile; install/remove partners; export the shop's data | Lift an admin suspension; see customers who connected elsewhere; read another shop |
| Merchant staff | Session + role | Issue connect QR codes (`customer.read`), see shop connections | Membership, profile, partners, export (owner only, tested) |
| Partner | `kr_pt_` bearer token (1 h, one installation, hashed at rest) | Read what the installation's scopes allow, for that one shop; register one webhook | Any write scope; any other shop; phone numbers; balances; customers who withdrew sharing |
| Platform admin | Admin session + `network.view` / `network.manage` (step-up) | Counts (small-cell suppressed); partner review and lifecycle; suspend a membership with a reason | See who is connected to whom; read customer data through network screens |
| Anonymous | none | Directory search (rate-limited, needs a query), public profile by slug | Any listing without a query; non-public, sandbox or non-member shops |

## Decisions

1. **Scan grants nothing.** A QR or link only identifies an invitation. Data moves only when the signed-in customer confirms (`acceptInvitation`). VERIFIED by `tests/phase19/network.test.ts` "scan alone grants nothing".
2. **Partner scopes are read-only.** `PARTNER_SCOPES` = `shop:read`, `customer:read`, `transaction:read`, `report:read`, `webhook:receive`. `FORBIDDEN_SCOPES` (`database:write`, `balance:write`, `ledger:write`, `payment:write`, `customer:contact`, `customer:write`) are rejected at application and at install. VERIFIED ("cannot request write or unknown scopes").
3. **Effective scope = installed ∩ approved.** A token carries the intersection; each call re-checks the token, installation status, partner lifecycle and the per-token rate limit (`partnerFromRequest`). A denial is audited as `network.partner_denied` and counted by the `partner_scope_denials` anomaly rule.
4. **Revocation is immediate.** Uninstall, suspension, revocation and secret rotation revoke live tokens in the same transaction. VERIFIED ("revocation is immediate").
5. **No unrestricted endpoint.** A test walks every API route file and fails if one exposes a network listing without scope (§53). VERIFIED ("no API route exposes an unrestricted network listing").
6. **Admins see counts, not edges.** `networkMetrics` returns aggregates with `<5` suppression; there is no admin "who is connected to whom" screen.
7. **AI has no network tool.** The assistant's tool list does not include any network function; offline sync carries no network operation. VERIFIED ("AI has no network tool").
8. **CSRF exemption is narrow.** `route({ csrfExempt: true })` is accepted only with `auth: "none"`; it is used only by `/api/partner/token` and the partner v1 routes, which authenticate by bearer token, never by cookie. A cookie session calling a partner route is refused (VERIFIED).

## Feature flags

All off by default: `network_connections`, `network_directory`, `partner_platform`. With a flag off the corresponding routes answer as if the feature did not exist, and core credit/payment/portal flows are unaffected (VERIFIED, "network failure isolation").
