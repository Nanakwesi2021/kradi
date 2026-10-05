/**
 * Dates as shopkeepers say them: "Aujourd’hui 14:32", "Hier", "28 sept.".
 * Moroccan month names in Arabic (شتنبر, not أيلول). 24-hour time.
 * Always rendered in the shop timezone so server and phone agree.
 */
import { LOCALE_META, type Locale } from "@/i18n/config";

export const SHOP_TZ = "Africa/Casablanca";

function parts(d: Date, tz: string) {
  const p = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(d);
  const get = (t: string) => Number(p.find((x) => x.type === t)?.value ?? 0);
  return { y: get("year"), m: get("month"), d: get("day"), hh: get("hour"), mm: get("minute") };
}

/** Calendar-day key in the shop timezone, e.g. "2026-10-04". */
export function dayKey(iso: string | Date, tz = SHOP_TZ): string {
  const p = parts(new Date(iso), tz);
  return `${p.y}-${String(p.m).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`;
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000);
}

export function formatTime(iso: string | Date, tz = SHOP_TZ): string {
  const p = parts(new Date(iso), tz);
  return `${String(p.hh).padStart(2, "0")}:${String(p.mm).padStart(2, "0")}`;
}

/** "Aujourd’hui", "Hier", "28 sept." (+ year if not this year). */
export function formatDay(iso: string | Date, locale: Locale, now: Date = new Date(), tz = SHOP_TZ): string {
  const key = dayKey(iso, tz);
  const diff = daysBetween(dayKey(now, tz), key);
  if (diff === 0) return LOCALE_META[locale].dates.today;
  if (diff === 1) return LOCALE_META[locale].dates.yesterday;
  const p = parts(new Date(iso), tz);
  const base = `${p.d} ${LOCALE_META[locale].dates.months[p.m - 1]}`;
  return p.y === parts(now, tz).y ? base : `${base} ${p.y}`;
}

/** "Aujourd’hui 14:32", "28 sept. 09:48". */
export function formatWhen(iso: string | Date, locale: Locale, now: Date = new Date(), tz = SHOP_TZ): string {
  return `${formatDay(iso, locale, now, tz)} ${formatTime(iso, tz)}`;
}
