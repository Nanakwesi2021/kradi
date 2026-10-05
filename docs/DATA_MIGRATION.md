# Data migration (Phase 13 §4, §63–§66, §84–§85)

## Existing merchants → organizations

Migration `drizzle/0013_phase13_organizations.sql` is additive:

1. New tables (`regions`, `organization_members`, `invitations`) and nullable/defaulted columns.
2. `INSERT INTO organization_members … SELECT id, owner_user_id, 'org_owner' FROM merchants ON CONFLICT DO NOTHING` — one owner row per existing merchant.
3. No UPDATE/DELETE of any existing row; no id changes; no ledger, balance, receipt, notification, subscription or audit change.

Evidence: `tests/phase13/migration.test.ts` migrates a database to the Phase 12 schema, loads two merchants with shops, staff, sessions, subscriptions, 10 customers, 30 chain-valid ledger rows, notifications and audit rows, fingerprints every id and total, applies the real migrations folder (only 0013 runs) and asserts: fingerprint identical; exactly one `org_owner` per merchant; every account reconciles against its ledger chain; an existing owner works and posts the next transaction; re-running the migrator is a no-op.

Production: apply with the reviewed migration process. **Gap (P1, pre-existing):** `scripts/migrate.ts` referenced in `db/client.ts` does not exist.

## Customer / staff / shop import, opening balances

**NOT IMPLEMENTED** in Phase 13. No import path exists, so no unvalidated data can enter. Required design when built:

- CSV upload → validation (phone format, duplicates within file and against the shop) → preview → explicit approval → per-row audit → all-or-nothing transaction, rollback on any error, error report.
- Opening balances: a dedicated ledger entry type (`opening_balance`, or `adjustment` with `metadata.kind = 'opening_balance'`), owner-only, reason and source mandatory, allowed only on an account with no prior transaction, posted through the ledger service (never a direct balance write), shown distinctly from ordinary credit. This needs an ADR and ledger tests before implementation.
