import type { Dictionary } from "./en";
import { LOCALE_META, type Locale } from "./config";
import type { TFn } from "./translate";

/**
 * Browser-side translation over ONE dictionary (already merged with the
 * English fallback on the server by clientDictionary). Imports no
 * dictionary, so client bundles never carry all three languages.
 */
const FSI = "\u2068";
const PDI = "\u2069";

function lookup(dict: Dictionary, key: string): string | null {
  let node: unknown = dict;
  for (const part of key.split(".")) {
    if (node && typeof node === "object" && part in node) node = (node as Record<string, unknown>)[part];
    else return null;
  }
  return typeof node === "string" && node.length > 0 ? node : null;
}

export function translatorFrom(locale: Locale, dict: Dictionary): TFn {
  const wrap = LOCALE_META[locale].isolateValues ? (v: string) => `${FSI}${v}${PDI}` : (v: string) => v;
  return (key, vars) => {
    const s = lookup(dict, key);
    if (s === null) return "…";
    return vars ? s.replace(/\{(\w+)\}/g, (m, v: string) => (v in vars ? wrap(String(vars[v])) : m)) : s;
  };
}
