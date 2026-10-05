/**
 * The single place that knows about languages (Phase 5 §2). Components and
 * formatters read these properties; nothing else compares locale codes.
 *
 * Resolution rule (Phase 5 §53), first match wins:
 *   1. the signed-in user's saved preference (users.locale);
 *   2. the language cookie of this browser session (kredi_locale);
 *   3. the browser/device Accept-Language header (first supported language);
 *   4. English.
 * Language is presentation only: it is never read by authorization, ledger,
 * payment or notification-routing logic, except to choose the words.
 */
export const LOCALES = ["en", "fr", "ar"] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = "en";
export const LOCALE_COOKIE = "kredi_locale";

export interface LocaleMeta {
  /** Name of the language in that language (language pickers). */
  nativeName: string;
  dir: "ltr" | "rtl";
  /** Wrap interpolated values in Unicode isolates (RTL text with Latin names/numbers). */
  isolateValues: boolean;
  /** Font stack variable for the language. */
  font?: string;
  money: { group: string; decimal: string; currency: string; spokenUnit: string; spokenPlus: string; spokenMinus: string };
  dates: { today: string; yesterday: string; months: readonly string[] };
}

const NNBSP = " ";

export const LOCALE_META: Record<Locale, LocaleMeta> = {
  en: {
    nativeName: "English",
    dir: "ltr",
    isolateValues: false,
    money: { group: ",", decimal: ".", currency: "MAD", spokenUnit: "dirhams", spokenPlus: "plus ", spokenMinus: "minus " },
    dates: { today: "Today", yesterday: "Yesterday", months: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] },
  },
  fr: {
    nativeName: "Français",
    dir: "ltr",
    isolateValues: false,
    money: { group: NNBSP, decimal: ",", currency: "MAD", spokenUnit: "dirhams", spokenPlus: "plus ", spokenMinus: "moins " },
    dates: { today: "Aujourd’hui", yesterday: "Hier", months: ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."] },
  },
  ar: {
    nativeName: "العربية",
    dir: "rtl",
    isolateValues: true,
    font: "var(--font-arabic)",
    money: { group: NNBSP, decimal: ",", currency: "درهم", spokenUnit: "درهم", spokenPlus: "زائد ", spokenMinus: "ناقص " },
    // Moroccan month names (شتنبر, not أيلول).
    dates: { today: "اليوم", yesterday: "البارح", months: ["يناير", "فبراير", "مارس", "أبريل", "ماي", "يونيو", "يوليوز", "غشت", "شتنبر", "أكتوبر", "نونبر", "دجنبر"] },
  },
};

export function isLocale(v: unknown): v is Locale {
  return typeof v === "string" && (LOCALES as readonly string[]).includes(v);
}

export function dirOf(locale: Locale): "ltr" | "rtl" {
  return LOCALE_META[locale].dir;
}

/** First supported language in an Accept-Language header, or null. */
export function localeFromAcceptLanguage(header: string | null | undefined): Locale | null {
  if (!header) return null;
  const ranked = header
    .split(",")
    .map((part) => {
      const [tag, ...params] = part.trim().split(";");
      const q = Number(params.find((p) => p.trim().startsWith("q="))?.split("=")[1] ?? 1);
      return { lang: (tag ?? "").toLowerCase().split("-")[0] ?? "", q: Number.isFinite(q) ? q : 0 };
    })
    .filter((x) => x.q > 0)
    .sort((a, b) => b.q - a.q);
  for (const r of ranked) if (isLocale(r.lang)) return r.lang;
  return null;
}

/** Phase 5 §53 rule as a pure function (tested). */
export function resolveLocale(input: { userPreference?: string | null; cookie?: string | null; acceptLanguage?: string | null }): Locale {
  if (isLocale(input.userPreference)) return input.userPreference;
  if (isLocale(input.cookie)) return input.cookie;
  return localeFromAcceptLanguage(input.acceptLanguage) ?? DEFAULT_LOCALE;
}
