import "server-only";
import { AppError } from "../errors";

/**
 * Money arithmetic for Domains B–D (Phase 17 §6). Integer minor units
 * (centimes) only, MAD only; intermediate products use BigInt so no
 * floating-point value ever touches an amount. Domain A (the credit ledger)
 * keeps its own helpers in lib/money.ts with the same rules.
 *
 * Rounding: HALF-UP on the absolute value (0.5 centime → 1), documented in
 * docs/FINANCIAL_INTEGRITY.md. It is the only rounding rule in the platform.
 */
export const CURRENCY = "MAD" as const;
/** Largest amount any Domain B–D object may carry: 10,000,000.00 MAD (≪ 2^53). */
export const MAX_MINOR = 1_000_000_000;

export function assertMinor(v: number, what = "amount", opts: { allowZero?: boolean; allowNegative?: boolean } = {}): number {
  if (!Number.isSafeInteger(v)) throw new AppError("VALIDATION", { fields: { [what]: "integer_minor_units" } });
  if (!opts.allowNegative && v < 0) throw new AppError("VALIDATION", { fields: { [what]: "negative" } });
  if (!opts.allowZero && v === 0) throw new AppError("VALIDATION", { fields: { [what]: "zero" } });
  if (Math.abs(v) > MAX_MINOR) throw new AppError("AMOUNT_TOO_LARGE", { maxMinor: MAX_MINOR });
  return v;
}

export function assertCurrency(c: string): typeof CURRENCY {
  if (c !== CURRENCY) throw new AppError("VALIDATION", { fields: { currency: "MAD_only" } });
  return CURRENCY;
}

/** amount × bps / 10 000, rounded half-up, exact (BigInt). Sign follows the amount. */
export function applyBps(amountMinor: number, bps: number): number {
  if (!Number.isInteger(bps) || bps < 0 || bps > 10_000) throw new AppError("VALIDATION", { fields: { bps: "range" } });
  const a = BigInt(Math.abs(amountMinor));
  const q = (a * BigInt(bps) * 2n + 10_000n) / 20_000n;
  const r = Number(q);
  return amountMinor < 0 ? -r : r;
}

export function sum(values: number[]): number {
  let s = 0n;
  for (const v of values) s += BigInt(v);
  if (s > BigInt(Number.MAX_SAFE_INTEGER) || s < -BigInt(Number.MAX_SAFE_INTEGER)) throw new AppError("AMOUNT_TOO_LARGE");
  return Number(s);
}
