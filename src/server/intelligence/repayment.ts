import type { CustomerFeatures } from "./features";

/**
 * Repayment pattern and payment-delay estimation (Phase 18 §12–§13, §56).
 * Pure functions over one merchant–customer relationship's own history (no
 * personal attributes, no other merchant's data, no demographic input).
 *
 * repayment-pattern/1: "behind usual pattern" when the days since the last
 * repayment exceed max(7, 1.5 × the 75th percentile of the customer's past
 * intervals). Needs ≥ 3 intervals.
 *
 * payment-delay/1: P(no repayment in the next H days | none for d days),
 * estimated from the customer's own intervals longer than d (empirical
 * conditional survival). Refuses below 3 such intervals.
 * payment-delay/2: the same count shrunk toward the shop's pooled intervals
 * with weight k = 5 pseudo-observations, so it can answer with less history.
 * RETIRED after shadow evaluation: its prior counts only COMPLETED intervals,
 * so customers who stopped paying never enter it (right-censoring) and it
 * under-estimates delay (docs/MODEL_EVALUATION.md). Code kept so its stored
 * predictions stay explainable.
 * payment-delay/3: v2 with a censoring-aware prior — Kaplan–Meier over the
 * shop's completed intervals AND the open gaps of customers who still owe.
 *
 * The probability is an empirical frequency, so a confidence interval is
 * meaningful: we return a 90% Wilson interval and the sample size n. Nothing
 * here decides anything: outputs are shown as estimates, with their facts.
 */
export const PATTERN_VERSION = "repayment-pattern/1";
export const DELAY_VERSIONS = ["payment-delay/1", "payment-delay/2", "payment-delay/3"] as const;
export type DelayVersion = (typeof DELAY_VERSIONS)[number];
export const HORIZON_DAYS = 14;
const SHRINK_K = 5;

export function quantile(xs: number[], q: number): number {
  const s = [...xs].sort((a, b) => a - b);
  if (!s.length) return NaN;
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return s[lo]! + (s[hi]! - s[lo]!) * (pos - lo);
}
const r1 = (x: number) => Math.round(x * 10) / 10;
const r3 = (x: number) => Math.round(x * 1000) / 1000;

export type PatternStatus = "no_balance" | "insufficient_history" | "within_pattern" | "behind_pattern";
export interface Pattern {
  status: PatternStatus;
  version: string;
  intervals: number;
  medianDays: number | null;
  p75Days: number | null;
  daysSinceLastPayment: number | null;
  thresholdDays: number | null;
}

export function repaymentPattern(f: CustomerFeatures): Pattern {
  const I = f.repayment_intervals_v1;
  const base = { version: PATTERN_VERSION, intervals: I.length, daysSinceLastPayment: f.days_since_last_payment_v1 };
  if (f.outstanding_minor_v1 <= 0) return { ...base, status: "no_balance", medianDays: null, p75Days: null, thresholdDays: null };
  if (I.length < 3 || f.days_since_last_payment_v1 === null) return { ...base, status: "insufficient_history", medianDays: I.length ? r1(quantile(I, 0.5)) : null, p75Days: null, thresholdDays: null };
  const p75 = quantile(I, 0.75);
  const threshold = Math.max(7, 1.5 * p75);
  return { ...base, status: f.days_since_last_payment_v1 > threshold ? "behind_pattern" : "within_pattern", medianDays: r1(quantile(I, 0.5)), p75Days: r1(p75), thresholdDays: r1(threshold) };
}

/** 90% Wilson score interval for a proportion. */
export function wilson(p: number, n: number, z = 1.645): [number, number] {
  if (n <= 0) return [0, 1];
  const d = 1 + (z * z) / n;
  const c = (p + (z * z) / (2 * n)) / d;
  const h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [r3(Math.max(0, c - h)), r3(Math.min(1, c + h))];
}

export interface DelayEstimate {
  status: "estimated" | "insufficient_history" | "no_balance";
  version: DelayVersion;
  horizonDays: number;
  /** P(no repayment within horizonDays). */
  probability: number | null;
  /** Effective sample size behind the probability. */
  n: number;
  interval90: [number, number] | null;
  /** Middle half of the further wait observed in comparable past intervals (days). */
  expectedFurtherDelayDays: [number, number] | null;
}

/** Shop prior: the same conditional frequency on the shop's pooled intervals (null below 5 comparable intervals). */
export function shopPrior(pool: number[], d: number, h = HORIZON_DAYS): { p: number; n: number } | null {
  const atRisk = pool.filter((i) => i > d);
  if (atRisk.length < 5) return null;
  return { p: atRisk.filter((i) => i > d + h).length / atRisk.length, n: atRisk.length };
}

/** A pooled observation: a completed interval (event) or a gap still open at the snapshot (censored). */
export interface PoolObs {
  days: number;
  event: boolean;
}

const lowerBound = (xs: number[], x: number) => {
  let lo = 0, hi = xs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (xs[mid]! < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
};

/** Pre-sorted pool for fast Kaplan–Meier queries (one per shop and snapshot). */
export class KmPool {
  private readonly all: number[];
  private readonly events: number[];
  constructor(obs: PoolObs[]) {
    this.all = obs.map((o) => o.days).sort((a, b) => a - b);
    this.events = obs.filter((o) => o.event).map((o) => o.days).sort((a, b) => a - b);
  }
  /** P(T > d + h | T > d), leaving out one censored observation (the subject's own open gap). Null below 5 at risk. */
  conditional(d: number, h: number, excludeCensored: number | null = null): { p: number; n: number } | null {
    const atRisk = (t: number, strict: boolean) => this.all.length - lowerBound(this.all, strict ? t + 1e-9 : t) - (excludeCensored !== null && (strict ? excludeCensored > t : excludeCensored >= t) ? 1 : 0);
    const n = atRisk(d, true);
    if (n < 5) return null;
    let s = 1;
    let i = lowerBound(this.events, d + 1e-9);
    while (i < this.events.length && this.events[i]! <= d + h) {
      const t = this.events[i]!;
      let j = i;
      while (j < this.events.length && this.events[j] === t) j++;
      const r = atRisk(t, false);
      if (r > 0) s *= 1 - (j - i) / r;
      i = j;
    }
    return { p: s, n };
  }
}

/** Kaplan–Meier P(T > d + h | T > d) over pooled observations; null below 5 at risk at d. */
export function kmConditional(obs: PoolObs[], d: number, h = HORIZON_DAYS): { p: number; n: number } | null {
  return new KmPool(obs).conditional(d, h);
}

/** `km`: the shop's pool for v3. The customer's own open gap (d) is left out of the prior: it is what is being predicted. */
export function delayEstimate(version: DelayVersion, f: CustomerFeatures, pool: number[], h = HORIZON_DAYS, km: KmPool | null = null): DelayEstimate {
  const none = { version, horizonDays: h, probability: null, n: 0, interval90: null, expectedFurtherDelayDays: null };
  if (f.outstanding_minor_v1 <= 0) return { ...none, status: "no_balance" };
  const d = f.days_since_last_payment_v1;
  if (d === null || f.repayment_intervals_v1.length === 0) return { ...none, status: "insufficient_history" };
  const atRisk = f.repayment_intervals_v1.filter((i) => i > d);
  const late = atRisk.filter((i) => i > d + h).length;
  const residual = (xs: number[]) => (xs.length >= 3 ? ([r1(quantile(xs, 0.25) - d), r1(quantile(xs, 0.75) - d)] as [number, number]) : null);
  if (version === "payment-delay/1") {
    if (atRisk.length < 3) return { ...none, status: "insufficient_history" };
    const p = late / atRisk.length;
    return { status: "estimated", version, horizonDays: h, probability: r3(p), n: atRisk.length, interval90: wilson(p, atRisk.length), expectedFurtherDelayDays: residual(atRisk) };
  }
  const prior = version === "payment-delay/3" ? (km ? km.conditional(d, h, d) : null) : shopPrior(pool, d, h);
  if (!prior) {
    if (atRisk.length < 3) return { ...none, status: "insufficient_history" };
    const p = late / atRisk.length;
    return { status: "estimated", version, horizonDays: h, probability: r3(p), n: atRisk.length, interval90: wilson(p, atRisk.length), expectedFurtherDelayDays: residual(atRisk) };
  }
  const n = atRisk.length + SHRINK_K;
  const p = (late + SHRINK_K * prior.p) / n;
  return { status: "estimated", version, horizonDays: h, probability: r3(p), n, interval90: wilson(p, n), expectedFurtherDelayDays: residual(atRisk.length >= 3 ? atRisk : pool.filter((i) => i > d)) };
}
