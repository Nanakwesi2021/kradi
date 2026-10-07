# Network incident response (Phase 19)

Severity follows INCIDENT_RESPONSE.md. Network incidents never justify touching the ledger: the network writes no financial table (VERIFIED, "network code never writes financial tables").

## Kill switches (admin → Settings → Feature flags, audited)

| Flag | Turning it off stops | Does not affect |
|---|---|---|
| `network_connections` | New QR/link connections, previews | Existing accounts, credit, payments, portal, customer revocation view |
| `network_directory` | Public search and profile pages | Merchant operations |
| `partner_platform` | Token issuance and every partner API call | Merchant API keys, merchant webhooks |

## Playbooks

| Incident | Signal | Immediate action | Then |
|---|---|---|---|
| Partner credential leaked | Partner report, `partner_scope_denials`, unusual access log volume | `/admin/network` → partner → **Rotate secret** (kills every token) or **Suspend** | Read `network_access_log` for that partner to scope exposure; notify affected merchants; CNDP notification assessment (REQUIRES_LEGAL_REVIEW) |
| Partner misuse of data | Merchant complaint | Suspend (tokens die, webhooks stop) | Review contract; revoke with reason |
| Invitation spam / phone harvesting | `network_invitation_spam` | Admin suspends the shop's membership (`network.manage`, reason required) | The merchant cannot lift it |
| Connect probing (token guessing) | `network_connect_probing`, `network.invitation_rejected` audits | Per-user limit already blocks (20 / 10 min); for a wave, turn off `network_connections` | Tokens are 192-bit; guessing is infeasible, so a wave means leaked links: revoke the poster invitations of that shop |
| Directory scraping | rate-limit counters (`dir:`), `dirLimited` metric | Lower nothing in code; turn off `network_directory` if needed | Profiles hold only public fields by design |
| Referral farming | `referral_farming` | Human review | No automatic rejection |
| Wrong data shared | Customer complaint | Customer withdraws sharing (immediate); admin can suspend membership | Investigate via audit + access log |

## Evidence to collect

`audit_logs` (`network.*`), `network_access_log`, `network_consent_events`, `partner_status_events`, `webhook_deliveries` (partner payloads are ids only). All except audit logs are immutable by trigger.
