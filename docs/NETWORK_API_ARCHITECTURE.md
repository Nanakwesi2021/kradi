# Network API architecture (Phase 19)

All routes use the shared `route()` wrapper (auth, CSRF, request id, error mapping, rate limits) and call domain functions in `src/server/network/*`. No route queries tables directly.

| Route | Auth | Purpose | Limits |
|---|---|---|---|
| `GET /api/m/network` | merchant | Membership, profile, invitations, connections, partners for this shop | — |
| `PUT /api/m/network/membership` | merchant + `shop.settings` | Join / leave | — |
| `PUT /api/m/network/profile` | merchant + `shop.settings` | Public profile | slug/category/services validated |
| `POST /api/m/network/invitations` | merchant + `customer.read` | One-time QR (10 min) or poster (30 d, 200 uses) | 60 / shop / h |
| `POST /api/m/network/invitations/[id]/revoke` | merchant | Revoke an invitation | — |
| `POST /api/m/network/partners`, `.../[id]/revoke` | merchant + `shop.settings` | Install / remove a partner | — |
| `GET /api/m/export` | merchant + `shop.settings` | Shop export | 3 / shop / h; ≤100k ledger rows |
| `GET /api/me/network` | user | My shops, consents, accesses | — |
| `POST /api/me/network/preview` | user | What accepting will share | 20 / user / 10 min |
| `POST /api/me/network/accept` | user | Confirm connection (idempotent) | as preview |
| `POST /api/me/network/revoke` | user | Withdraw sharing with a shop | — |
| `GET /api/me/export` | user | Personal export | 5 / user / h |
| `GET /api/network/directory` | none | Search (≥2 chars or a filter; 20 per page; offset ≤80) | 30 / caller / min |
| `POST /api/partner/apply` | user | Partner application | 3 / user / day |
| `POST /api/partner/token` | none, `csrfExempt` | client id + secret + installation → 1 h token | 30 / client / min |
| `GET /api/partner/v1/{shop,customers,transactions,reports}` | partner token | Reads per PARTNER_DATA_CONTRACTS.md | 120 / token / min |
| `POST /api/partner/v1/webhooks` | partner token + `webhook:receive` | One endpoint | SSRF guard |
| `GET /api/admin/network` | admin `network.view` | Metrics + partner list | — |
| `POST /api/admin/network/partners/[id]`, `.../rotate` | admin `network.manage` (step-up) | Lifecycle, rotation | reason required |
| `PUT /api/admin/network/memberships/[shopId]` | admin `network.manage` | Suspend / reinstate | reason required |

**Not provided, by design:** `GET /network/all`, any graph traversal, any customer lookup by phone across shops, any partner write endpoint. A test fails if such a route appears.

Error codes reuse the catalogue; the only new one is `NETWORK_INVITATION_INVALID` (422, generic by design).
