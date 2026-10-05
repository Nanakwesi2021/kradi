import { ar } from "./ar";
import { en, type Dictionary } from "./en";
import { fr } from "./fr";
import { DEFAULT_LOCALE, LOCALE_META, type Locale } from "./config";
import { registerTranslator } from "./shared";
export { translatorFrom } from "./runtime";

const DICTS: Record<Locale, Dictionary> = { en, fr, ar };

type Leaves<T, P extends string = ""> = {
  [K in keyof T & string]: T[K] extends string ? `${P}${K}` : Leaves<T[K], `${P}${K}.`>;
}[keyof T & string];

/** Every valid translation key, e.g. "customer.addCredit". */
export type TKey = Leaves<Dictionary>;
export type TVars = Record<string, string | number>;
export type TFn = (key: TKey, vars?: TVars) => string;

function lookup(dict: Dictionary, key: string): string | null {
  let node: unknown = dict;
  for (const part of key.split(".")) {
    if (node && typeof node === "object" && part in node) node = (node as Record<string, unknown>)[part];
    else return null;
  }
  return typeof node === "string" && node.length > 0 ? node : null;
}

/**
 * Missing translations (Phase 5 §50). Keys are type-checked, so this only
 * catches keys built at runtime (e.g. `errors.${code}`) or emptied strings.
 * Never shows "undefined" or the raw key when English has the text.
 */
const missing = new Map<string, number>();
export function missingTranslations(): { key: string; count: number }[] {
  return [...missing].map(([key, count]) => ({ key, count }));
}
function recordMissing(locale: Locale, key: string) {
  const id = `${locale}:${key}`;
  missing.set(id, (missing.get(id) ?? 0) + 1);
  if (process.env.NODE_ENV === "development") console.warn(`[i18n] missing ${id}`);
}

/** First-strong isolate: keeps a Latin name or an amount from reordering the Arabic around it. */
const FSI = "⁨";
const PDI = "⁩";

/** Requested language → English → a neutral "…" (never the key, never "undefined"). */
export function translator(locale: Locale): TFn {
  const dict = DICTS[locale];
  const wrap = LOCALE_META[locale].isolateValues ? (v: string) => `${FSI}${v}${PDI}` : (v: string) => v;
  return (key, vars) => {
    let s = lookup(dict, key);
    if (s === null) {
      recordMissing(locale, key);
      s = locale === DEFAULT_LOCALE ? null : lookup(DICTS[DEFAULT_LOCALE], key);
      if (s === null) {
        if (locale !== DEFAULT_LOCALE) recordMissing(DEFAULT_LOCALE, key);
        return "…";
      }
    }
    return vars ? s.replace(/\{(\w+)\}/g, (m, v: string) => (v in vars ? wrap(String(vars[v])) : m)) : s;
  };
}

export const dictionaries = DICTS;

/**
 * The single dictionary a browser needs (Phase 16 §40): the requested language
 * with English filled in for any missing or empty key, so the client applies
 * the same fallback without downloading every language (all three cost
 * ≈ 68 KB gzip on every page before this).
 */
export function clientDictionary(locale: Locale): Dictionary {
  const merge = (primary: unknown, fallback: unknown): unknown => {
    if (typeof fallback === "string") return typeof primary === "string" && primary.length > 0 ? primary : fallback;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(fallback as Record<string, unknown>)) out[k] = merge((primary as Record<string, unknown> | undefined)?.[k], (fallback as Record<string, unknown>)[k]);
    return out;
  };
  return locale === DEFAULT_LOCALE ? DICTS[locale] : (merge(DICTS[locale], DICTS[DEFAULT_LOCALE]) as Dictionary);
}

// Server side: shared components (components/ui/Rows, LimitBar) translate through this.
registerTranslator(translator);
