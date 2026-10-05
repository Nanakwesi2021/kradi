import type { Locale } from "./config";
import type { TFn } from "./translate";

/**
 * Translation for components rendered on BOTH sides (rows, badges, limit bar)
 * without importing any dictionary (Phase 16 §40).
 * - Server components: translate.ts registers the full translator factory.
 * - Client components (SSR and browser): I18nProvider registers the
 *   translator of its locale, built from the one dictionary the server sent.
 * Keyed by locale, so concurrent server renders in different languages never
 * see each other's translator (the dictionary for a locale is deterministic).
 */
const byLocale = new Map<Locale, TFn>();
let factory: ((locale: Locale) => TFn) | null = null;

export function registerTranslator(f: (locale: Locale) => TFn): void {
  factory = f;
}

export function registerLocaleTranslator(locale: Locale, t: TFn): void {
  byLocale.set(locale, t);
}

export function tFor(locale: Locale): TFn {
  const t = byLocale.get(locale) ?? factory?.(locale);
  if (!t) throw new Error(`i18n: no translator registered for ${locale}`);
  return t;
}
