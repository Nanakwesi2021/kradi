"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";
import { dirOf, type Locale } from "./config";
import type { TFn } from "./translate";
import type { Dictionary } from "./en";
import { translatorFrom } from "./runtime";
import { registerLocaleTranslator } from "./shared";

interface I18n {
  locale: Locale;
  dir: "ltr" | "rtl";
  t: TFn;
}

const Ctx = createContext<I18n | null>(null);

/** `dict` is clientDictionary(locale), computed on the server: only this language reaches the browser. */
export function I18nProvider({ locale, dict, children }: { locale: Locale; dict: Dictionary; children: ReactNode }) {
  const value = useMemo(() => {
    const t = translatorFrom(locale, dict);
    registerLocaleTranslator(locale, t);
    return { locale, dir: dirOf(locale), t };
  }, [locale, dict]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useI18n(): I18n {
  const v = useContext(Ctx);
  if (!v) throw new Error("useI18n outside I18nProvider");
  return v;
}
