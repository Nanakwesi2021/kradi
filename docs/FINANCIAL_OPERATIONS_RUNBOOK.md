# Financial operations runbook (Phase 17)

The entry point for the finance team. It covers:
- who does what;
- the daily, weekly and monthly cycle;
- what to do when a number looks wrong.

## Roles (RBAC)

| Permission | Allows | Step-up |
|---|---|---|
| `finance.view` | Overview, payment search, money trace, reports, journal, exceptions (read) | No |
| `finance.reconcile` | Run reconciliation, import settlements, move exceptions, request adjustments, reverse a journal entry | No |
| `finance.approve` | Decide waivers and adjustments requested by **someone else** | **Yes** |
| `finance.configure` | Fee schedules, period close | **Yes** |

- The role `finance_admin` holds all four.
- Four-eyes needs **two** finance admins. With one person, nothing above the thresholds can be approved, which is the intended safe failure.
- Platform `super_admin` is not a shortcut: every action goes through the same services and audit.

## Cycle

| When | What | Doc |
|---|---|---|
| Daily | Overview; yesterday's reconciliation; critical/high exceptions; new settlement batches | RECONCILIATION_RUNBOOK, SETTLEMENT_RUNBOOK |
| Daily | Refunds stuck `processing` > 24 h (integrity check `refund_state_mismatch`, money trace of the payment) | below |
| Weekly | Medium exceptions; delayed settlements; anomaly signals (`refund_burst`, `adjustment_volume`, `offline_backdated`) | FINANCIAL_RISK_ENGINE |
| Monthly | Period close; financial report per domain (`/api/admin/finance/report`); fee schedule review against contracts | SETTLEMENT_RUNBOOK §Month end |

## Looking something up

- **Money trace** (`Finance → Trace`, or `/api/admin/finance/trace?q=`). Accepts a payment id, a refund id, a provider reference or a ledger reference (`P-…`). Exceptions and batches list their payment, which you then trace. It shows the whole chain (FINANCIAL_EVENT_ARCHITECTURE.md §Correlation). Every lookup is audited.
- **Reports** (`/api/admin/finance/report`). Each section names its domain (A/B/C/D), source tables, scope, period and the statuses included. Never add numbers across domains.

## Common situations

| Situation | What it means | Action |
|---|---|---|
| A refund is stuck `processing` | Provider answered pending, or timed out | The notifications job re-asks the provider every cycle with the same key. Over 24 h: check the provider dashboard. Never mark it complete by hand |
| A refund is `failed` | Provider refused | The row is kept. A new refund request is allowed. Tell the merchant the provider's reason |
| Payment `needs_review` | The ledger refused the posting (e.g. account closed) | PAYMENT_RUNBOOK §Needs review |
| Merchant says "the balance is wrong" | Domain A question | Ledger reconciliation for the shop (Phase 3), then a correction through the four-eyes flow if needed |
| Provider fee changed | Contract change | New fee schedule version from today (`finance.configure`). History keeps the old one |
| Trial balance unbalanced | Should be impossible (DB trigger) | **P1.** Stop period close and call engineering. Integrity check `journal_unbalanced` will also fire |

## Feature flag

- `finance_infrastructure` (Admin → Settings → feature flags) is **off**. Turning it on starts journal posting, statement and settlement import, and the daily reconciliation.
- It is only allowed with the activation checklist in FINANCIAL_REGULATORY_BOUNDARIES.md complete. The flag change reason must cite the approval.
- Turning it off stops the imports and runs. Nothing is deleted, and turning it back on resumes from the stored state (imports are idempotent).

## Escalation

| Severity | Examples | To |
|---|---|---|
| P1 | Unbalanced journal; verified payment missing at provider; amount mismatch; integrity critical | On-call engineer + finance lead, immediately (ALERTING_POLICY.md) |
| P2 | `missing_in_kredi`, `ledger_missing` not auto-recovered, approval stuck | Finance lead same day |
| P3 | Fee mismatch, delayed settlement | Weekly review |
