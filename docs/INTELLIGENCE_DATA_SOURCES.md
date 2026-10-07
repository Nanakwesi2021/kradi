# Intelligence data sources (Phase 18 §5)

Each source has one class. **Derived, predicted and generated data never overwrite authoritative data.** They live in their own tables and no code path writes them back. VERIFIED by the write-allowlist tests:
- `tests/phase12/ai-assistant.test.ts`: Drizzle writes;
- `tests/phase18/intelligence.test.ts`: raw-SQL writes.

## AUTHORITATIVE (read-only to intelligence)

| Source | Truth about | Notes |
|---|---|---|
| `ledger_transactions` | Every credit, repayment, reversal (immutable, chained) | Features use server `created_at`; never `client_recorded_at` |
| `customer_accounts.balance_minor` | Current balance (DB-verified cache of the ledger) | Point-in-time features use `balance_after_minor` so backtests do not look ahead |
| `payments` (status `succeeded`/`refunded`) | Verified digital payments | Set only from a verified provider state |
| `payment_refunds` | Refund lifecycle | — |
| `settlement_batches` / `settlement_items` | Provider settlements | Flag-gated, sandbox |
| `reconciliation_exceptions`, `financial_reconciliation_runs` | Reconciliation truth | The assistant reads; it never moves them |
| `merchant_subscriptions` | Subscription status | — |
| `sync_operations`, `notifications`, `support_cases`, `sessions`, `staff_members` | Operational facts | — |

## DERIVED (deterministic from the above; recomputable)

| Output | Code | Stored? |
|---|---|---|
| Features `*_v1` | `features.ts` | In each prediction's `features` (snapshot) |
| Merchant insights, daily summary | `insights.ts` | No (on read) |
| Merchant health state | `health.ts` | Yes, as a prediction (`merchant-health`) |
| Churn level | `churn.ts` | No |
| Repayment pattern status | `repayment.ts` | Yes (`repayment-pattern`) |
| Anomaly / risk signals | `anomalies.ts` | `intelligence_anomalies` |
| Reconciliation priority, groups | `finance/assist.ts` | No (on read; view audited) |
| Payment success rate, activity trends | features | — |

## PREDICTED (estimates; may be wrong; always dated and versioned)

| Output | Code | Stored |
|---|---|---|
| P(no repayment within 14 days) with n and 90% interval | `repayment.ts` `delayEstimate` | `intelligence_predictions` (`payment-delay`) |
| Next-month platform revenue | `operations.ts` `revenueForecast` | No |
| Merchant inactivity | Health state AT_RISK/DORMANT; churn level | Health as a prediction (outcome: activity within 30 days) |

## GENERATED (text; never a source of numbers)

| Output | How |
|---|---|
| Assistant answer sentences | Translation key + exact database values. No model-written text is shown to users |
| Model classifier output | A JSON intent only, schema-validated; never shown |
| Explanations (what / why / next step) | Written templates filled with facts (anomalies, health signals, recon explanations) |

No component of KREDI shows text written by a model. When a model is configured, it only chooses an intent.
