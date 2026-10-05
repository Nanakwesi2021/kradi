# AI tool permissions (Phase 12 §40)

Each tool has its own authorization; access to the assistant does not grant data access.

| Tool | Stage | Staff permission | Staff | Manager | Owner | Data |
|---|---|---|---|---|---|---|
| `read_today_totals` | read | `customer.read` | ✓ | ✓ | ✓ | Today's payments/credits (not reversed), with references |
| `read_period_collected` | read | `reports.read` | ✗ | ✓ | ✓ | Last 7/30 days |
| `read_outstanding` | read | `customer.read` (+ `totals.read` for the total amount) | count only | ✓ | ✓ | Owing accounts, top 10 |
| `read_recent_payments` | read | `customer.read` | ✓ | ✓ | ✓ | Last 10 payments |
| `read_daily_summary` | read | `customer.read` | ✓ (no outstanding total) | ✓ | ✓ | TODAY block |
| `explain_feature` | read | none | ✓ | ✓ | ✓ | Fixed how-to text |
| `propose_payment` | recommend | `payment.record` + shop not suspended | ✓ | ✓ | ✓ | Proposal only |

Layers, in order: feature flag `merchant_assistant` (per shop/cohort/platform) → per-shop daily quota → admin allow-list `ai_allowed_tools` → tool permission (`requirePermission`, denial audited as `authz.denied`) → shop-scoped query.

## Admin side

| Permission | Roles | Grants |
|---|---|---|
| `intelligence.view` | owner, platform, operations, finance, security | Intelligence Center, anomalies, churn, forecast, clusters |
| `intelligence.review` | same | Review anomalies; run detection |
| `ai.view` | owner, platform, operations, security | AI usage, cost, provider status |
| `support.view` | (unchanged) | Case assistant panel |
| `configuration.update` + step-up | owner | AI settings (`ai_*`, `insights_max_visible`) |
| `flags.update` + step-up | owner | AI feature flags |

`analytics_admin` and `support_admin` cannot open the Intelligence Center (tested).
