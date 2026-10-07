# Network security audit (Phase 19)

**Date:** 2026-10-06. Method: code reading plus automated tests in `tests/phase19/network.test.ts` (22 tests) on PGlite. Labels: VERIFIED (passing test), UNVERIFIED, NOT_TESTED.

| # | Threat | Control | Evidence |
|---|---|---|---|
| S1 | Shop B discovers that a phone is a customer at Shop A | Per-shop duplicate check; identical responses; generic invitation errors | VERIFIED ("scan alone grants nothing", "replay…", Phase 13/16 tenant tests) |
| S2 | QR scan leaks data | Preview shows only the shop's public name; accept needs a session and explicit confirmation | VERIFIED |
| S3 | Invitation replay / reuse | Single-use tokens consumed atomically; posters capped (200 uses, 30 d); re-accept by the same person is idempotent, by anyone else generic error | VERIFIED |
| S4 | Token guessing / enumeration | 192-bit tokens hashed at rest; 20 previews / user / 10 min; rejections audited; `network_connect_probing` rule | VERIFIED |
| S5 | Invitation spam to harvest phones | 60 / shop / h hard limit; `network_invitation_spam` rule; admin can suspend membership | VERIFIED (limit, rule) |
| S6 | Directory scraping / "list all" | Needs ≥2 chars or a filter; 20 per page; offset ≤80; 30 / caller / min; only public + member + non-sandbox profiles | VERIFIED |
| S7 | Unrestricted graph endpoint | None exists; a test scans every route file | VERIFIED |
| S8 | Partner write access | No write scope exists; forbidden scopes rejected at apply and install | VERIFIED |
| S9 | Partner scope escalation / cross-shop / IDOR | Token bound to one installation; scope = installed ∩ approved; queries keyed by installation shop | VERIFIED |
| S10 | Leaked partner token survives revocation | Uninstall / suspend / revoke / rotate revoke tokens in the same transaction; 1 h TTL | VERIFIED |
| S11 | Sandbox reaching production | Sandbox token only for the synthetic shop; synthetic phones never messaged | VERIFIED |
| S12 | Partner webhook leaks money or names | ids-only payload; delivery only with active installation + `webhook:receive` | VERIFIED |
| S13 | CSRF on partner routes / cookie misuse | `csrfExempt` only with `auth: "none"`; partner routes refuse cookie sessions | VERIFIED |
| S14 | Staff changes membership, profile, partners or exports shop data | Owner-only (`shop.settings`) | VERIFIED |
| S15 | Merchant lifts an admin suspension | Refused | VERIFIED |
| S16 | Network failure corrupts finance | Network writes no financial table (static test); flags off ⇒ credit, payment, portal unaffected | VERIFIED |
| S17 | AI acts on the network | No network tool; no offline network ops | VERIFIED (static) |
| S18 | Export leaks other customers / shops | Customer export keyed by verified phone; merchant export by shop; rate-limited; audited | VERIFIED |
| S19 | Admin sees the social graph | Counts only, `<5` suppression | VERIFIED |
| S20 | Webhook SSRF via partner endpoint | Existing engine guard (URL + DNS at delivery) | VERIFIED (Phase 14/16 tests); partner path reuses it |
| S21 | Secret timing attack | Constant-time comparison (`timingSafeEqual`) | UNVERIFIED by test (code reading) |
| S22 | Brute force on `/api/partner/token` | 30 / client / min | VERIFIED via limit code path; no load test — NOT_TESTED at scale |
| S23 | Penetration test by a third party | — | NOT_TESTED |

## Open items

- No external penetration test (S23). Required before `partner_platform` is turned on in production.
- Legal review of consent texts, directory and partner processing: REQUIRES_LEGAL_REVIEW.
- N11, N12 (global locale and opt-out) accepted as P3, see NETWORK_PRIVACY_MODEL.md.

**No P0 or P1 security finding is open.**
