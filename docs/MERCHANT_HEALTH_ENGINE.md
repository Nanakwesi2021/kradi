# Merchant health engine (Phase 18 §9–§10)

**Version:** `merchant-health/1`.
**Code:** `src/server/intelligence/health.ts`.
**Audience:** KREDI admins with `intelligence.view` only.

Merchant health is an **operational** metric for the success team: is the shop using KREDI, and is something in the way?

**It is not:**
- a public score;
- a customer credit score;
- a financial eligibility score;
- a merchant credit score.

It is never shown to merchants or customers, and it triggers nothing.

## States (rules, applied in order)

| State | Rule |
|---|---|
| DORMANT | Shop ≥ 14 days old and no credit or repayment in 30 days |
| AT_RISK | Any of the following. Open support cases are listed alongside, but never decide alone |
| HEALTHY | ≥ 5 active customers in 30 days, activity not falling (≥ 90% of last week, or ≥ 5 this week when last week < 10), staff seen within 3 days, no open support case, no risk signal |
| STABLE | Everything else, including new shops without enough history |

**AT_RISK signals:**
- this week ≤ half of last week (last week ≥ 10);
- no activity for ≥ 10 days;
- staff not seen for ≥ 14 days;
- ≥ 3 sync refusals in 14 days;
- subscription `past_due` / `cancelled` / `paused`;
- digital payment success < 50%.

Thresholds are **relative** (this week vs last week), so a small shop is not judged against a large one. VERIFIED by a test: a 6-customer shop with steady volume is HEALTHY.

## Inputs

Shop features v1 (`INTELLIGENCE_DATA_SOURCES.md`):
- `tx_7d_v1`, `tx_prev_7d_v1`, `tx_30d_v1`, `days_since_last_tx_v1`;
- `active_customers_30d_v1`, `customers_total_v1`;
- `days_since_staff_seen_v1`, `sync_refused_14d_v1`, `open_support_cases_v1`;
- `subscription_status_v1`, `digital_payment_success_30d_v1`, `shop_age_days_v1`.

Reversal pairs are excluded from activity.

## Output

`{ state, signals[], version }`. Each signal carries its values, for example `{ code: "activity_halved", current: 8, previous: 20 }`. Admin screen: Intelligence → Merchant health.

## Churn (§10)

`churn-rules/1` (Phase 12) remains the churn view: LOW/MEDIUM/HIGH with reasons and recommendations.
- **No trained churn model:** KREDI has no labelled churn outcomes. Stored health predictions now record whether the shop was active in the following 30 days, which is the label a future model would need.
- Wording is always "likely" or "risk". Never "will churn".

## Evaluation

- Outcome = any credit or repayment within 30 days of the snapshot.
- On synthetic data the health engine could **not** be meaningfully evaluated: the synthetic shops have no sessions, support cases or subscription events, and none went inactive (n = 44 outcomes, base rate 0). **NOT_MEASURED** until pilot data exists. See MODEL_EVALUATION.md.
