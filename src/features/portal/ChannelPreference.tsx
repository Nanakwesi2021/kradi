"use client";

import { useState } from "react";
import { api } from "@/client/api";
import { ChipGroup } from "@/components/ui/Fields";
import { useToast } from "@/components/ui/Toast";
import { useI18n } from "@/i18n/client";
import type { TKey } from "@/i18n/translate";

type Channel = "sms" | "whatsapp" | "email" | "push";
const LABEL: Record<Channel, TKey> = { sms: "cust.channelSms", whatsapp: "cust.channelWhatsapp", email: "cust.channelEmail", push: "cust.channelPush" };

/** Preferred channel among the channels that are actually configured (Phase 5 §27, §31). */
export function ChannelPreference({ current, available }: { current: Channel; available: Channel[] }) {
  const { t } = useI18n();
  const toast = useToast();
  const [value, setValue] = useState<Channel>(available.includes(current) ? current : (available[0] ?? "sms"));
  return (
    <div>
      {available.length > 1 ? (
        <ChipGroup
          label={t("cust.channel")}
          value={value}
          onChange={async (c: Channel) => {
            setValue(c);
            const r = await api("/api/me/preferences", { method: "PATCH", body: { channel: c } });
            toast(r.ok ? t("cust.smsSaved") : t(`errors.${r.code}`), r.ok ? undefined : "error");
          }}
          options={available.map((c) => ({ value: c, label: t(LABEL[c]) }))}
        />
      ) : (
        <p className="t2" style={{ margin: 0 }}>
          {t("cust.channel")} <strong>{available.length ? t(LABEL[available[0]!]) : "—"}</strong>
        </p>
      )}
      <p className="cap" style={{ margin: "6px 0 0" }}>
        {t("cust.channelsHelp")}
      </p>
    </div>
  );
}
