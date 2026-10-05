"use client";

import { useState } from "react";
import { api } from "@/client/api";
import { Switch } from "@/components/ui/Fields";
import { useToast } from "@/components/ui/Toast";
import { useI18n } from "@/i18n/client";

/** Customer opt-out of transactional SMS (opt-in by default when a shop adds them). */
export function SmsPreference({ initialOptOut }: { initialOptOut: boolean }) {
  const { t } = useI18n();
  const toast = useToast();
  const [receive, setReceive] = useState(!initialOptOut);
  const [busy, setBusy] = useState(false);
  return (
    <Switch
      checked={receive}
      disabled={busy}
      label={t("cust.smsToggle")}
      help={t("cust.smsHelp")}
      onChange={async (v) => {
        setBusy(true);
        setReceive(v);
        const r = await api("/api/me/preferences", { method: "PATCH", body: { smsOptOut: !v } });
        setBusy(false);
        if (r.ok) toast(t("cust.smsSaved"));
        else {
          setReceive(!v);
          toast(r.network ? t("errors.NETWORK") : t(`errors.${r.code}`), "error");
        }
      }}
    />
  );
}
