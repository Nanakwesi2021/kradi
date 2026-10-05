"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "@/client/api";
import { Icon } from "@/components/ui/Icon";
import { useToast } from "@/components/ui/Toast";
import { useI18n } from "@/i18n/client";
import { LOCALES, LOCALE_META, type Locale } from "@/i18n/config";

/**
 * Language choice for every screen (Phase 5 §7). Saved on the server for a
 * signed-in user (and the cookie), then the page re-renders in place:
 * client state such as a half-filled form is kept by router.refresh().
 */
export function LanguageSwitch() {
  const { locale, t } = useI18n();
  const router = useRouter();
  const toast = useToast();
  const set = async (l: Locale) => {
    if (l === locale) return;
    const r = await api("/api/locale", { body: { locale: l } });
    if (!r.ok) toast(t(`errors.${r.code}`), "error");
    router.refresh();
  };
  return (
    <div className="seg" role="radiogroup" aria-label={t("language.label")}>
      {LOCALES.map((l) => (
        <button
          key={l}
          type="button"
          role="radio"
          aria-checked={locale === l}
          lang={l}
          dir={LOCALE_META[l].dir}
          style={LOCALE_META[l].font ? { fontFamily: LOCALE_META[l].font } : undefined}
          onClick={() => void set(l)}
        >
          {LOCALE_META[l].nativeName}
        </button>
      ))}
    </div>
  );
}

export function LogoutButton() {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className="row"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        await api("/api/auth/logout", { body: {} });
        // Full reload on purpose: drops every piece of client state from the signed-out session.
        // eslint-disable-next-line @next/next/no-location-assign-relative-destination
        window.location.assign("/welcome");
      }}
    >
      <span className="ic-c bg-neutral">
        <Icon name="logout" size={20} />
      </span>
      <span className="grow t1">{t("auth.logout")}</span>
    </button>
  );
}
