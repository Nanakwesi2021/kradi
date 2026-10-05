"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { api } from "@/client/api";
import { ChipGroup, Switch } from "@/components/ui/Fields";
import { useToast } from "@/components/ui/Toast";
import { useI18n } from "@/i18n/client";

interface Policy {
  automationEnabled: boolean;
  cooldownHours: number;
  maxPer30Days: number;
  quietStartHour: number;
  quietEndHour: number;
  minDaysSinceLastPayment: number;
}

const HOURS = Array.from({ length: 24 }, (_, h) => h);

/** Every change saves immediately; the server re-checks every bound (and so does the database). */
export function ReminderPolicyForm({ initial, automationAvailable }: { initial: Policy; automationAvailable: boolean }) {
  const { t } = useI18n();
  const toast = useToast();
  const router = useRouter();
  const [p, setP] = useState(initial);
  const fromId = useId();
  const toId = useId();

  const save = async (patch: Partial<Policy>) => {
    const before = p;
    setP({ ...p, ...patch });
    const r = await api("/api/m/reminder-policy", { method: "PUT", body: patch });
    if (!r.ok) {
      setP(before);
      toast(r.message ?? t(`errors.${r.code}`), "error");
      return;
    }
    toast(t("intel.saved"));
    router.refresh();
  };
  const hh = (h: number) => `${String(h).padStart(2, "0")}:00`;

  return (
    <div className="scroll" style={{ gap: 18 }}>
      <p className="t2" style={{ margin: 0 }}>
        {t("intel.remIntro")}
      </p>
      <div className="list">
        <div className="row static">
          <div className="grow">
            {automationAvailable ? (
              <Switch checked={p.automationEnabled} onChange={(v) => void save({ automationEnabled: v })} label={t("intel.remAuto")} help={t("intel.remAutoHelp")} />
            ) : (
              <>
                <div className="t1">{t("intel.remAuto")}</div>
                <div className="cap">{t("intel.remAutoUnavailable")}</div>
              </>
            )}
          </div>
        </div>
      </div>
      <ChipGroup
        label={t("intel.remCooldown")}
        value={p.cooldownHours}
        onChange={(v) => void save({ cooldownHours: v })}
        options={[24, 48, 72, 168].map((n) => ({ value: n, label: n % 24 === 0 && n > 24 ? t("intel.days", { n: n / 24 }) : t("intel.hours", { n }) }))}
      />
      <ChipGroup label={t("intel.remMax")} value={p.maxPer30Days} onChange={(v) => void save({ maxPer30Days: v })} options={[1, 2, 3, 4, 6].map((n) => ({ value: n, label: String(n) }))} />
      <div>
        <p className="lbl">{t("intel.remQuiet")}</p>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <label className="sr-only" htmlFor={fromId}>
            {t("intel.remQuiet")}
          </label>
          <div className="field" style={{ width: "auto" }}>
            <select id={fromId} value={p.quietStartHour} onChange={(e) => void save({ quietStartHour: Number(e.target.value) })} dir="ltr">
              {HOURS.map((h) => (
                <option key={h} value={h}>
                  {hh(h)}
                </option>
              ))}
            </select>
          </div>
          <span className="t2">{t("intel.remQuietAnd")}</span>
          <label className="sr-only" htmlFor={toId}>
            {t("intel.remQuietAnd")}
          </label>
          <div className="field" style={{ width: "auto" }}>
            <select id={toId} value={p.quietEndHour} onChange={(e) => void save({ quietEndHour: Number(e.target.value) })} dir="ltr">
              {HOURS.map((h) => (
                <option key={h} value={h}>
                  {hh(h)}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>
      <ChipGroup
        label={t("intel.remMinDays")}
        value={p.minDaysSinceLastPayment}
        onChange={(v) => void save({ minDaysSinceLastPayment: v })}
        options={[3, 7, 14, 30].map((n) => ({ value: n, label: t("intel.days", { n }) }))}
      />
    </div>
  );
}
