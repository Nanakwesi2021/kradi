# Partner operations runbook (Phase 19)

## Lifecycle

`applied → review → approved → sandbox → active`, with `suspended` and `revoked` (terminal). Transitions are enforced by `PARTNER_TRANSITIONS`; each is recorded in `partner_status_events` (immutable) and audited. Every admin step requires `network.manage` with step-up and a reason. The applicant cannot review their own application (VERIFIED).

| Step | Admin action | System effect |
|---|---|---|
| review | Read purpose, data requirements, contacts, retention | — |
| approved | Set approved scopes (subset of requested, read-only) | — |
| sandbox | Move to sandbox | Client secret issued and **shown once**; a synthetic sandbox shop and installation are created |
| active | All 9 security review items ticked | Environment switches to production; merchants can install it |
| suspended | Reason | All tokens revoked; webhooks stop delivering |
| revoked | Reason | Terminal; tokens revoked |

## Security review items (all required for `active`)

business purpose; API scopes minimal; data requirements; security contact verified; credential handling; webhook endpoint and signature verification; data retention; privacy review; incident contact.

## Secret handling

- Stored hashed; compared in constant time.
- **Rotate** from `/admin/network`: issues a new secret (shown once) and revokes every live token immediately.
- Never send a secret over chat or email in clear; hand over through the partner's secure channel (process REQUIRES_LEGAL_REVIEW / security sign-off).

## Health

Per partner, 7 days: calls and scope refusals (`/admin/network`). Repeated refusals trigger `partner_scope_denials`. Webhook delivery health is the existing engine's (failing / dead letter).

## Offboarding

Revoke the partner; ask for written confirmation of data deletion per the declared retention (contractual, not technically enforceable).
