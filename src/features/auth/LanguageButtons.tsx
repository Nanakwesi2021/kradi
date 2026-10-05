"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "@/client/api";
import { Button } from "@/components/ui/Button";
import { LOCALES, LOCALE_META, type Locale } from "@/i18n/config";

export function LanguageButtons({ intent, label }: { intent: "merchant" | "customer"; label: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState<Locale | null>(null);
  const choose = async (locale: Locale) => {
    setBusy(locale);
    // Even if this fails (offline), continue: the language can be changed later.
    await api("/api/locale", { body: { locale } });
    router.push(`/login${intent === "customer" ? "?intent=customer" : ""}`);
    router.refresh();
  };
  return (
    <div className="foot">
      <p className="sec" style={{ textAlign: "center" }}>
        {label}
      </p>
      <div className="stack-sm" style={{ gap: 8 }}>
        {LOCALES.map((l, i) => (
          <Button
            key={l}
            variant={i === 0 ? "ink" : "ghost"}
            onClick={() => choose(l)}
            loading={busy === l}
            lang={l}
            dir={LOCALE_META[l].dir}
            style={LOCALE_META[l].font ? { fontFamily: LOCALE_META[l].font } : undefined}
          >
            {LOCALE_META[l].nativeName}
          </Button>
        ))}
      </div>
    </div>
  );
}
