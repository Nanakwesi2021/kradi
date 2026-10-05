/**
 * The single place where money is parsed and formatted.
 *
 * Amounts are integers in centimes ("minor units"). No floating-point
 * arithmetic is ever applied to an amount. Display follows the approved
 * design: two decimals, decimal comma, narrow no-break space for thousands,
 * "MAD" in French and "درهم" in Arabic. Western digits in both locales.
 */
import { LOCALE_META, type Locale } from "@/i18n/config";

/**
 * Supported currencies. Only MAD today; the table keeps precision per
 * currency so a second currency is a data change, not a code rewrite.
 */
export const CURRENCIES = { MAD: { minorDigits: 2 } } as const;
export type Currency = keyof typeof CURRENCIES;
export const CURRENCY: Currency = "MAD";
export const MINOR_PER_UNIT = 100;

export function isCurrency(v: unknown): v is Currency {
  return typeof v === "string" && Object.hasOwn(CURRENCIES, v);
}

export function assertCurrency(v: unknown): Currency {
  if (!isCurrency(v)) throw new RangeError(`unsupported currency ${String(v)}`);
  return v;
}

/** Integer-only arithmetic. Every result is checked to stay a safe integer. */
export const minor = {
  add(a: number, b: number): number {
    return assertSafeMinor(assertSafeMinor(a) + assertSafeMinor(b), "sum");
  },
  sub(a: number, b: number): number {
    return assertSafeMinor(assertSafeMinor(a) - assertSafeMinor(b), "difference");
  },
  neg(a: number): number {
    // 0 - 0 would give -0; normalise so "-0,00 MAD" can never be displayed.
    return assertSafeMinor(a) === 0 ? 0 : -a;
  },
  sum(values: readonly number[]): number {
    return values.reduce((acc, v) => minor.add(acc, v), 0);
  },
  /** -1, 0, 1 */
  compare(a: number, b: number): -1 | 0 | 1 {
    assertSafeMinor(a);
    assertSafeMinor(b);
    return a < b ? -1 : a > b ? 1 : 0;
  },
  isPositive(a: number): boolean {
    return assertSafeMinor(a) > 0;
  },
  /** Validation for an amount entered by a person: positive, integer, within a cap. */
  isValidAmount(a: unknown, maxMinor: number): a is number {
    return typeof a === "number" && Number.isSafeInteger(a) && a > 0 && a <= maxMinor;
  },
};

const MINUS = "−";

export function isSafeMinor(v: unknown): v is number {
  return typeof v === "number" && Number.isSafeInteger(v);
}

export function assertSafeMinor(v: number, label = "amount"): number {
  if (!Number.isSafeInteger(v)) throw new RangeError(`${label} must be a safe integer of minor units`);
  return v;
}

/**
 * Parses user input such as "28", "28,5", "28.50", "2 450,00" into minor
 * units. Returns null for anything malformed, negative or with more than two
 * decimals. Pure string arithmetic: "0.1" is never a float.
 */
export function parseAmountToMinor(input: string): number | null {
  // Any of the three languages: "2 450,50" (fr/ar), "2,450.50" (en), "28.5", "28,5".
  // With both separators the last one is the decimal mark; a single separator is
  // the decimal mark, so an ambiguous "1,234" is refused (3 decimals), never misread.
  let s = input.replace(/[\s\u00a0\u202f]/g, "");
  const lastDot = s.lastIndexOf(".");
  const lastComma = s.lastIndexOf(",");
  if (lastDot >= 0 && lastComma >= 0) {
    const decimal = lastDot > lastComma ? "." : ",";
    s = s.split(decimal === "." ? "," : ".").join("").replace(",", ".");
  } else {
    s = s.replace(",", ".");
  }
  const m = /^(\d{1,13})(?:\.(\d{0,2}))?$/.exec(s);
  if (!m) return null;
  const whole = Number(m[1]);
  const frac = (m[2] ?? "").padEnd(2, "0");
  const minor = whole * MINOR_PER_UNIT + Number(frac);
  return Number.isSafeInteger(minor) ? minor : null;
}

export function currencyLabel(locale: Locale): string {
  return LOCALE_META[locale].money.currency;
}

export interface MoneyParts {
  sign: "" | "+" | typeof MINUS;
  whole: string;
  decimals: string;
  currency: string;
}

export function moneyParts(
  minor: number,
  locale: Locale,
  opts: { signed?: boolean; forceSign?: "+" | "-" } = {},
): MoneyParts {
  assertSafeMinor(minor);
  if (Object.is(minor, -0)) minor = 0;
  const abs = Math.abs(minor);
  const whole = Math.trunc(abs / MINOR_PER_UNIT)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, LOCALE_META[locale].money.group);
  const decimals = (abs % MINOR_PER_UNIT).toString().padStart(2, "0");
  let sign: MoneyParts["sign"] = "";
  if (opts.forceSign) sign = opts.forceSign === "+" ? "+" : MINUS;
  else if (opts.signed && minor > 0) sign = "+";
  else if (minor < 0) sign = MINUS;
  return { sign, whole, decimals, currency: currencyLabel(locale) };
}

/** "2 450,00 MAD", "+28,00 MAD", "−50,00 درهم". */
export function formatMoney(
  minor: number,
  locale: Locale,
  opts: { signed?: boolean; forceSign?: "+" | "-"; currency?: boolean } = {},
): string {
  const p = moneyParts(minor, locale, opts);
  const num = `${p.sign}${p.whole}${LOCALE_META[locale].money.decimal}${p.decimals}`;
  return opts.currency === false ? num : `${num} ${p.currency}`;
}

/** Spoken form for screen readers, e.g. "plus 28,00 dirhams". */
export function moneyAriaLabel(minor: number, locale: Locale, signed = false): string {
  const p = moneyParts(minor, locale, { signed });
  const m = LOCALE_META[locale].money;
  const sign = p.sign === "+" ? m.spokenPlus : p.sign ? m.spokenMinus : "";
  return `${sign}${p.whole.split(m.group).join("")}${m.decimal}${p.decimals} ${m.spokenUnit}`;
}
