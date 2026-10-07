import "server-only";
import { AppError } from "../errors";

/**
 * Commerce arithmetic (Phase 20). Same rule as the rest of the platform
 * (finance/money.ts): integer minor units, BigInt intermediates, HALF-UP.
 * Quantities are integer thousandths of the product unit ("milli").
 */
export const MILLI = 1000;

/** a × b / d, rounded half-up, exact. a, b ≥ 0; d > 0. */
export function mulDiv(a: number, b: number, d: number): number {
  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || !Number.isSafeInteger(d) || a < 0 || b < 0 || d <= 0) throw new AppError("VALIDATION", { fields: { amount: "integer" } });
  const q = (BigInt(a) * BigInt(b) * 2n + BigInt(d)) / (2n * BigInt(d));
  if (q > BigInt(Number.MAX_SAFE_INTEGER)) throw new AppError("AMOUNT_TOO_LARGE");
  return Number(q);
}

/** Price of a quantity: unit price × qty_milli / 1000, half-up. */
export const lineGross = (unitPriceMinor: number, qtyMilli: number) => mulDiv(unitPriceMinor, qtyMilli, MILLI);

/** Tax included in a tax-inclusive amount: amount × rate / (10 000 + rate), half-up. */
export const includedTax = (amountMinor: number, rateBp: number) => (rateBp === 0 ? 0 : mulDiv(amountMinor, rateBp, 10_000 + rateBp));

/**
 * Splits `total` across `weights` in proportion, largest remainder first, so the
 * parts always add up to exactly `total` (cart discounts across lines).
 */
export function allocate(total: number, weights: number[]): number[] {
  const sumW = weights.reduce((s, w) => s + w, 0);
  if (total === 0 || sumW === 0) return weights.map(() => 0);
  const raw = weights.map((w) => (BigInt(total) * BigInt(w)) / BigInt(sumW));
  const rem = weights.map((w, i) => ({ i, r: (BigInt(total) * BigInt(w)) % BigInt(sumW) }));
  const parts = raw.map(Number);
  let left = total - parts.reduce((s, p) => s + p, 0);
  rem.sort((a, b) => (a.r === b.r ? a.i - b.i : a.r > b.r ? -1 : 1));
  for (const { i } of rem) {
    if (left <= 0) break;
    parts[i]! += 1;
    left -= 1;
  }
  return parts;
}

/** Discrete units are sold whole; measured units (kg, l, m…) in thousandths. */
export const DISCRETE_UNITS = new Set(["piece", "pack", "box"]);
export function assertQty(unit: string, qtyMilli: number, field = "qtyMilli") {
  if (!Number.isSafeInteger(qtyMilli) || qtyMilli <= 0 || qtyMilli > 1_000_000_000) throw new AppError("VALIDATION", { fields: { [field]: "positive_integer" } });
  if (DISCRETE_UNITS.has(unit) && qtyMilli % MILLI !== 0) throw new AppError("VALIDATION", { fields: { [field]: "whole_units" } });
}
