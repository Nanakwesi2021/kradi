# Error budget policy (Phase 16 §6)

Applies from the first production deployment. The SLOs and how each SLI is computed are defined in SLO_SLA_SLI.md. The budget is evaluated over a **rolling 28 days**.

## Budget

`error budget = (1 − SLO) × eligible events in the window`

For example, for API availability at 99.5%, 0.5% of eligible requests may fail. At 1 million requests in 28 days, that is 5,000 failed requests.

**Ledger integrity has no budget.** Any of the following is an immediate P1 incident, whatever the budget says:
- a `balance_mismatch`, `ledger_chain_break`, `ledger_tenant_mismatch` or `payment_ledger_mismatch` finding;
- a duplicate financial effect;
- a cross-tenant access.

## Burn-rate alerts (multi-window)

| Severity | Condition | Meaning |
|---|---|---|
| Page (P1) | 14.4× burn over 1 h **and** 5 min | 2% of the monthly budget gone in an hour |
| Page (P2) | 6× burn over 6 h **and** 30 min | 5% gone in 6 h |
| Ticket (P3) | 1× burn over 3 days | On track to exhaust the budget |

These need a metrics backend that keeps request counts across restarts, and none exists yet (OBSERVABILITY_ARCHITECTURE.md). Until then, the admin deep health is the only view: 5-minute window, per process. **The policy is defined but cannot be enforced automatically today.**

## Policy by remaining budget

| Remaining budget | Release policy |
|---|---|
| > 50% | Normal releases. |
| 25–50% | Releases continue. Every change touching money, auth, sync or migrations needs a second reviewer and a canary. |
| 0–25% | **Feature freeze** for the affected service: only reliability fixes, security fixes and reverts. A reliability owner is named. |
| Exhausted | Freeze extends to every service sharing the failure cause. A post-incident review is required before the freeze lifts. Lifting needs the engineering lead **and** product owner. |

## Rules

1. A freeze never blocks security fixes, data-integrity fixes, or a rollback.
2. Planned maintenance announced 48 h ahead on the status page does not consume budget. Unannounced maintenance does.
3. Failures caused by an external provider are budgeted against the provider-dependent SLO (payments, notifications), never against the ledger or API SLO. They still count as real impact.
4. If the budget is exhausted twice in a quarter, the next quarter starts with a reliability sprint, so feature velocity cannot systematically consume reliability.
5. Every P1/P2 consumes budget **and** gets a written review: timeline, root cause, detection gap, follow-ups with owners.

## Owners

| Role | Owns |
|---|---|
| Engineering lead | Calling a freeze |
| On-call engineer | Declaring incidents |
| Product owner | Co-signing the lifting of a freeze |

These are roles, not people. **No people are assigned yet**, which is a launch blocker (ON_CALL_RUNBOOK.md).
