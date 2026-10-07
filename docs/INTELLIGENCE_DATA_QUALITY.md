# Intelligence data quality (Phase 18 §6)

Bad data must not silently become a signal. The gate is `shopHistories()` in `src/server/intelligence/features.ts`. It runs before any customer feature is computed, and its report is stored with every customer prediction (`intelligence_predictions.quality`).

| Check | Rule | Effect | Evidence |
|---|---|---|---|
| Reversed rows | A row that has a reversal | Excluded from repayments/credits (the balance chain still uses it) | VERIFIED (`excludedReversed`) |
| Reversal rows | `reverses_transaction_id` not null | Excluded the same way | VERIFIED (`excludedReversals`) |
| Future-dated rows | `created_at` > now + 5 min | Excluded; quality `degraded` | VERIFIED |
| Device time | `client_recorded_at` | Never used for intervals. Skew > 30 days counted (`offlineSkewed`); > 20% of rows → `degraded` | Counted |
| Cross-tenant contamination | Ledger row whose account belongs to another shop | Quality `unusable` → **no prediction for that shop** (logged `intelligence.data_quality_unusable`) | **Impossible at the DB level**: composite FK `ledger_account_shop_fk` refuses the row (VERIFIED). The gate is defense in depth |
| Invalid currency | Non-MAD | Impossible: DB CHECK `ledger_currency_mad` | DB |
| Invalid amounts | ≤ 0, > bounds | Impossible: DB checks and `assertMinor` | DB |
| Impossible states | Status outside the machine | Impossible: DB CHECKs and state machines (Phase 17) | DB |
| Duplicate records/events | Same operation twice | Impossible in the ledger (unique operation id). Predictions are unique per (model, version, subject, day) | DB |
| Stale records | Old snapshot shown as current | Every output carries `generatedAt` / `dataThrough` | — |
| Insufficient history | < 3 intervals (pattern, delay v1); < 5 at risk (shop prior) | `insufficient_history`: no estimate is made | VERIFIED |

**Data quality drift:** the quality report is stored per prediction, so `degraded` frequency can be tracked over time.

**Known gap:** churn (Phase 12) counts reversal rows as activity. Left unchanged, because changing it would change outputs without a version. Phase 18's health engine uses the clean features instead.
