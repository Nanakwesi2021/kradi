# Intelligence engine (Phase 12)

All figures are SQL over authoritative tables; definitions match `docs/financial-metrics.md` (posted and not reversed).

## Merchant insights (§5, §53)

`merchantInsights(db, ctx)` → at most `insights_max_visible` (default 4) items, sorted by priority:

| Priority | Kind | Rule | Link |
|---|---|---|---|
| 1 urgent | `open_disputes` | disputes open/under review | notifications |
| 1 | `sync_refused` | offline operations refused in 7 days | sync |
| 2 financial | `unusual_activity` | open transaction anomalies for the shop, 7 days | activity |
| 2 | `overdue_customers` | owing and no payment for `overdueAfterDays` (amount only with `totals.read`) | carnet (overdue) |
| 3 operational | `failed_messages` | failed notifications, 7 days | notifications |
| 3 | `sync_waiting` | queue size reported by devices seen in 7 days | sync |
| 4 recommendation | `reminder_candidates` | owing, no payment for the policy's minimum days, reminder policy allows now | carnet (owing) |
| 4 | `activity_down` | last-7-day ledger rows < half of the previous 7 days (≥ 10) | activity |

Flag: `merchant_insights` (default on). Offline, the panel shows "Insights unavailable while offline." The Credit / Payment buttons stay above the panel.

## Daily summary (§6)

`dailySummary`: credits recorded (count, amount), payments received (count, amount, customers), customers with a balance, outstanding total (`totals.read` only), operations waiting to sync, refused operations. Shop time zone. The merchant can hide it (per device).

## Customer facts (§7)

`customerFacts`: balance, "Payment overdue", days since last payment / activity, 90-day payments and credits (count, amount), and whether a reminder can be sent now (with the reason when not). No score.

## Churn (§16–§18)

`assessChurn` → `LOW | MEDIUM | HIGH` with reasons and recommendations, version `churn-rules/1`:

| Reason | Rule |
|---|---|
| `activity_declined` | previous 7 days ≥ 10 rows and current ≤ 50 % |
| `no_activity` | shop ≥ 7 days old, no row for ≥ 10 days |
| `no_recent_login` | no staff session seen for ≥ 14 days |
| `onboarding_incomplete` | shop ≥ 14 days old, < 5 customers |
| `open_support_issues` | any open case |
| `sync_problems` | ≥ 3 refused operations in 14 days |
| `subscription_at_risk` | subscription `past_due`, `cancelled` or `paused` |
| `messages_failing` | ≥ 10 messages in 30 days and ≥ 30 % failed |

HIGH: ≥ 3 reasons, or no activity ≥ 21 days, or activity down ≥ 75 %. MEDIUM: 1–2 reasons. **Statistical prediction was evaluated and not deployed**: there is no labelled churn history (see AI_EVALUATION.md).

## Operational intelligence (§19–§29)

| Function | Output |
|---|---|
| `errorClusters` | Rejected sync ops (kind, code, app versions), failed notifications (channel, error, template), failed payments (provider, status, reason), rejected webhooks, API 5xx (process window) |
| `incidentCandidates` | Clusters ≥ 20 in an hour or ≥ 3 shops, suggested severity/title, related open incidents. An admin creates the incident. |
| `offlineIntelligence` | Devices with operations waiting > 24 h, backlog, repeated conflicts, refusals/retries by app version (diagnostic only) |
| `paymentIntelligence` | Per provider: failure rate 24 h vs previous 7 days, confirmation p50/p95, needs-review count; webhooks totals/rejected/duplicates/p95 processing |
| `reconciliationIntelligence` | Mismatch findings in investigation order with plain explanations; duplicate webhooks |
| `billingIntelligence` | Subscriptions by status, trials ending ≤ 7 days, past due |
| `revenueForecast` | MRR ACTUAL by month; FORECAST (OLS, ±2σ residual) only with ≥ 3 months of data, else `INSUFFICIENT_DATA` |
| `supportCaseIntelligence` | Redacted summary, suggested category/priority (keyword rules EN/FR/AR), related records, duplicates (same shop + category, 7 days), related open incidents, next step |
