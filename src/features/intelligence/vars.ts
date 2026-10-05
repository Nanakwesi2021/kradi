import { formatMoney } from "@/lib/money";
import type { Locale } from "@/i18n/config";

/**
 * Turns exact server values into display variables: every `…Minor` value is
 * formatted with the deterministic money formatter (never by a model), and
 * renamed (`minor` → `amount`, `creditMinor` → `credit`).
 */
export function displayVars(vars: Record<string, string | number>, locale: Locale): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(vars)) {
    if (/minor$/i.test(k) && typeof v === "number") out[k === "minor" ? "amount" : k.replace(/Minor$/, "")] = formatMoney(v, locale);
    else out[k] = v;
  }
  return out;
}
