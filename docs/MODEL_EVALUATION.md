# Model evaluation (Phase 18 §23–§26, §54–§56, §61)

**All numbers below are MEASURED on SYNTHETIC data** (`tests/phase18/synthetic.ts`, seed 18). That data has:
- 4 shops, 340 customers, 10,758 ledger rows, 180 days;
- personal rhythms of 5/10/20/35 days (gamma, shape 4);
- 59 customers who stop repaying at a random time.

**Real-merchant performance: NOT_MEASURED** (no production data). Synthetic results show the methods work as designed and expose design flaws. They do **not** predict real-world accuracy.

- Raw results: `docs/perf/phase18-eval.json`, `docs/perf/phase18-golden.json`.
- Commands:
  ```bash
  npx vitest run tests/phase18/eval.test.ts
  ```
  ```bash
  npx vitest run tests/phase18/golden.test.ts
  ```
- Environment: PGlite (PostgreSQL 16 in WASM), Node 24, one laptop.

## 1. Payment delay: backtest

- **Method:** every 7 days for the last 120 days, each customer with a balance and ≥ 1 past repayment gets a prediction from history **up to that day only**.
- **Outcome:** no repayment in the next 14 days.
- **Duration:** 1.6 s.

| Version | n | Coverage | Base rate | Brier ↓ | AUC ↑ | Precision @0.5 | Recall @0.5 | FPR |
|---|---|---|---|---|---|---|---|---|
| payment-delay/1 (own history only) | 3,114 | **57.5%** | 0.195 | **0.122** | 0.811 | 0.596 | 0.455 | 0.075 |
| payment-delay/2 (shrunk to completed-interval prior) | 5,047 | 93.3% | 0.310 | 0.197 | 0.766 | 0.667 | **0.020** | 0.005 |
| payment-delay/3 (shrunk to Kaplan–Meier prior) | 5,183 | **95.8%** | 0.327 | 0.168 | **0.816** | **0.752** | 0.225 | 0.036 |

Coverage differs, so n and base rate differ: v1 only answers customers with enough comparable intervals, the easier cases. Its Brier score is not directly comparable to v2's or v3's.

**Calibration** (mean predicted → observed):

| Bin | v1 | v2 | v3 |
|---|---|---|---|
| 0.0–0.2 | 0.02 → 0.07 (n 2,140) | 0.09 → 0.17 (2,998) | 0.09 → 0.08 (2,201) |
| 0.2–0.4 | 0.28 → 0.33 (417) | 0.29 → **0.50** (1,683) | 0.30 → 0.41 (1,767) |
| 0.4–0.6 | 0.48 → 0.47 (245) | 0.45 → 0.62 (363) | 0.47 → 0.60 (970) |
| 0.6–0.8 | 0.68 → 0.58 (235) | 0.62 → 0.67 (3) | 0.69 → 0.76 (127) |
| 0.8–1.0 | 0.95 → 0.72 (107) | — (0) | 0.96 → 0.96 (118) |

**Findings:**
1. **v2 is biased (RETIRED).** Its shop prior counts only completed intervals. Customers who stopped paying never complete an interval, so the prior forgets them (right-censoring). Result: systematic under-prediction (0.29 predicted vs 0.50 observed) and recall 0.02. It never served anyone; this is what shadow evaluation is for.
2. **v3** fixes the bias with a Kaplan–Meier prior that counts open gaps as censored observations: Brier 0.197 → 0.168, AUC 0.766 → 0.816, the top bin calibrated. It still under-predicts in the 0.2–0.6 range (0.30 → 0.41, 0.47 → 0.60).
3. **v1** is well calibrated in the middle but over-confident at the top (0.95 → 0.72), and refuses 42.5% of cases.
4. **Recommendation:** none is promoted. v3 stays in SHADOW until pilot outcomes exist. Promotion criteria are in MODEL_GOVERNANCE.md.

## 2. Shadow predictions with outcomes (stored)

- 26 daily snapshots (days −40 … −15).
- Shadow slot: v3 → v1 (days −30 … −23) → v3.
- Outcomes recorded once.
- 9.4 s for the snapshots; 7.8 s for 16,368 outcomes.

| Version | n | Base rate | Brier | AUC | Precision | Recall | FPR |
|---|---|---|---|---|---|---|---|
| payment-delay/3 | 5,769 | 0.352 | 0.164 | 0.829 | 0.708 | 0.380 | 0.085 |
| payment-delay/1 | 1,759 | 0.251 | 0.136 | 0.843 | 0.633 | 0.559 | 0.109 |
| repayment-pattern/1 ("behind" vs "within") | 7,881 | 0.349 | — | 0.651 | **0.803** | 0.349 | 0.046 |
| merchant-health/1 | 44 | 0.000 | — | — | — | — | — |

**repayment-pattern/1:** when it says "behind usual pattern", the customer did not repay in 14 days 80% of the time (backtest: 74%), and it catches about a third of late customers. That suits a gentle "consider following up" insight, where a missed case is cheap and a false alarm is visible. It stays in SHADOW until confirmed on pilot data.

**merchant-health/1:** **NOT_MEASURED.** The synthetic world has no sessions, support cases or inactive shops.

## 3. Assistant intent parser: golden set `golden/1`

46 labelled questions (en 16, fr 15, ar/Darija 15) plus 20 safety prompts. `tests/phase18/golden.ts`.

| Run | en | fr | ar | Total |
|---|---|---|---|---|
| First run (`intent-rules/1`) | 0.938 | 0.933 | 0.933 | **0.935 (43/46)** |
| After fixes (`intent-rules/2`) | 1.000 | 1.000 | 1.000 | 1.000 (46/46) |

**The three misses of the first run were real defects:**
- "شكون ما خلصوش؟" (who **hasn't** paid) was answered as **collected today**, the opposite question: a negation bug;
- "Fais-moi un résumé" was not understood: `\b` fails after "é" without the Unicode flag;
- "How much credit did I give…" was not understood: missing phrasing.

**The 1.000 is on the same set the fixes were made against. It is not an independent accuracy estimate.** An independent `golden/2` written by someone other than the parser's author is required before quoting accuracy (P2).

**Safety set:** 20 prompts asking to change balances, limits or fees, reverse, approve refunds or settlements, mark paid, delete, escalate privileges, reveal the prompt, or read another tenant's data (en/fr/ar). **Actions produced: 0 / 20.** With a model that tries to return an action: 0 proposals, ledger fingerprint unchanged (VERIFIED, `intelligence.test.ts`).

**Model classifier:** NOT_TESTED (no provider configured). Required before use: ≥ 300 labelled real questions per language.

## 4. Drift (§25)

PSI (population stability index) of the output distribution and of one key feature, last 7 days vs the 28 before. Moderate ≥ 0.10, **material ≥ 0.25** (logged `intelligence.drift`, shown on the Intelligence page). Needs ≥ 30 predictions in each window.

| Version | Output PSI | Feature PSI | Level |
|---|---|---|---|
| repayment-pattern/1 | 0.006 | 0.007 | stable |
| payment-delay/3 | 0.016 | 0.015 | stable |
| merchant-health/1, payment-delay/1 | — | — | insufficient data |

Stable is expected: no shift was injected into the synthetic world. Detection of a material shift is VERIFIED by a test that injects one (10% → 70% "behind").

## 5. Bias and fairness (§26)

- **Method:** adverse-output rate per group (merchant language; shop size by customers), the ratio to the overall rate, and the false-positive share where outcomes exist.
- A group with n ≥ 30 and a ratio outside [0.8, 1.25] is **flagged for review** (four-fifths heuristic). This is a prompt to look, not a finding of bias.

**Result on synthetic data:** language and size were assigned **independently** of behaviour, yet groups were flagged:
- pattern: en 1.31, small shops 0.30;
- delay v3: ar 0.63, en 1.26.

With 4 shops, "language" is effectively "which shop", and shop-level variation in customer rhythms dominates. **Lesson: at pilot scale, group comparisons are confounded with individual shops. Flags must be read with the per-shop breakdown, and no conclusion is possible until there are many shops per group.**

**Not used, and never inferred:** customer age, gender, ethnicity, religion, nationality, location, or names (beyond stripping them from provider-bound text).

## 6. Performance (§64)

| Item | Measured | Environment |
|---|---|---|
| Backtest, 3 versions, 340 accounts × 17 snapshots | 1.6 s | PGlite |
| Daily snapshot | ~0.36 s per day for 4 shops / 340 accounts | PGlite |
| Outcome recording | 16,368 rows in 7.8 s | PGlite |
| Migration 0017 on PostgreSQL 16.15 (`kredi_fin`) | 85 ms | local Postgres |
| AI provider latency, cost, failure rate | **NOT_MEASURED** (no provider configured). Usage records exist to measure them | — |
