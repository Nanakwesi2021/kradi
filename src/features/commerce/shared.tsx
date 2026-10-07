"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/client/api";
import { useToast } from "@/components/ui/Toast";
import { useI18n } from "@/i18n/client";
import { LOCALE_META, type Locale } from "@/i18n/config";
import type { TKey } from "@/i18n/translate";

/** "1,5 kg", "3 pièces": quantities are integer thousandths of the unit (server rule). */
export function formatQty(qtyMilli: number, unit: string, locale: Locale, t: (k: TKey) => string): string {
  const whole = Math.trunc(Math.abs(qtyMilli) / 1000);
  const frac = Math.abs(qtyMilli) % 1000;
  const n = frac ? `${whole}${LOCALE_META[locale].money.decimal}${String(frac).padStart(3, "0").replace(/0+$/, "")}` : String(whole);
  return `${qtyMilli < 0 ? "−" : ""}${n} ${t(`com.unit_${unit}` as TKey)}`;
}

/** "1,5" or "1.5" → 1500. Null when not a quantity. */
export function parseQty(input: string): number | null {
  const m = /^\s*(\d{1,7})(?:[.,](\d{1,3}))?\s*$/.exec(input);
  if (!m) return null;
  return Number(m[1]) * 1000 + Number((m[2] ?? "0").padEnd(3, "0"));
}

/** Calls the API, shows the translated error or a success toast, refreshes the page data. */
export function useAction() {
  const { t } = useI18n();
  const toast = useToast();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const run = async <T,>(path: string, init: { method?: "POST" | "PUT" | "PATCH" | "DELETE"; body?: unknown }, done?: TKey): Promise<T | null> => {
    setBusy(true);
    const r = await api<T>(path, { method: init.method ?? "POST", body: init.body ?? {} });
    setBusy(false);
    if (!r.ok) {
      toast(r.network ? t("errors.NETWORK") : (r.message ?? t(`errors.${r.code}` as TKey)), "error");
      return null;
    }
    if (done) toast(t(done));
    router.refresh();
    return r.data;
  };
  return { run, busy };
}
