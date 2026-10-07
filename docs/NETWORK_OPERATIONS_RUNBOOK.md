# Network operations runbook (Phase 19)

## Activation order (none of this is done; all flags are off)

1. Legal review of consent texts, directory and partner processing (REQUIRES_LEGAL_REVIEW).
2. Apply migration `0018_phase19_network.sql` (non-destructive; tested on a Phase 17 database: identity, accounts and ledger identical, no network rows created).
3. Turn on `network_connections` for a pilot cohort; watch `network_invitation_spam`, `network_connect_probing`, rejected-attempt counts.
4. Turn on `network_directory` once a few pilot merchants have published profiles.
5. `partner_platform` only after a first partner has passed review in sandbox.

## Daily checks

- `/admin/network`: rejected connect attempts, directory requests over the limit, partner scope refusals.
- Anomaly queue: the four network rules.
- Job `maintenance`: steps `networkInvitations` (expires invitations) and `partnerTokens` (purges tokens expired > 30 days) must succeed.

## Common tasks

| Task | How |
|---|---|
| Customer says a shop still messages them after withdrawing | Check `network_consents` (status `revoked`, latest) and `notifications` (status `skipped`, `last_error = consent_revoked`). The check is at send time, so messages queued before the revocation but sent after are also skipped |
| Merchant cannot rejoin | Membership `suspended` by admin: only `network.manage` can reinstate, with a reason |
| Poster QR leaked | Merchant revokes the invitation in **More → Network** and issues a new one |
| Export failed with rate limit | Limits: customer 5/h, merchant 3/h. Wait; do not raise ad hoc |
| Shop marked sandbox by mistake | `is_sandbox` is set only by `createSandboxWorld`; a production shop never gets it. If found, treat as an incident |

## Do not

- Write to `network_*` tables by hand (consents, consent events and access log are immutable or undeletable by trigger).
- Produce lists of who is connected to whom for anyone outside an approved legal request.
