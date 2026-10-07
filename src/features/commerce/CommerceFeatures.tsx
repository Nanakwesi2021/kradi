"use client";

import { Badge } from "@/components/ui/Badge";
import { Switch } from "@/components/ui/Fields";
import { useI18n } from "@/i18n/client";
import type { TKey } from "@/i18n/translate";
import { useAction } from "./shared";

export interface FeatureRow {
  feature: string;
  flag: boolean;
  entitled: boolean;
  active: boolean;
  usable: boolean;
  requires: string[];
}

/**
 * Commerce activation (§97–§99): each feature is off until the owner turns it
 * on. Turning one off hides it and keeps every record. Features not in the
 * plan, or not enabled by KREDI, say so instead of offering a switch.
 */
export function CommerceFeatures({ features, canManage }: { features: FeatureRow[]; canManage: boolean }) {
  const { t } = useI18n();
  const { run, busy } = useAction();
  return (
    <div className="list">
      {features.map((f) => {
        const blocked = !f.flag ? "com.notEnabled" : !f.entitled ? "com.notInPlan" : null;
        return (
          <div key={f.feature} className="row" style={{ alignItems: "flex-start" }}>
            <div className="grow stack-sm">
              {blocked || !canManage ? (
                <>
                  <div className="between">
                    <div className="t1">{t(`com.f_${f.feature}` as TKey)}</div>
                    {f.active ? <Badge tone="pay">{t("com.on")}</Badge> : <Badge tone="neutral">{t("com.off")}</Badge>}
                  </div>
                  <div className="cap">{t(`com.f_${f.feature}_help` as TKey)}</div>
                  {blocked ? <div className="cap">{t(blocked as TKey)}</div> : null}
                </>
              ) : (
                <Switch
                  checked={f.active}
                  disabled={busy}
                  label={t(`com.f_${f.feature}` as TKey)}
                  help={`${t(`com.f_${f.feature}_help` as TKey)}${f.requires.length ? ` ${t("com.requires")} ${f.requires.map((r) => t(`com.f_${r}` as TKey)).join(", ")}.` : ""}`}
                  onChange={(on) => void run("/api/m/commerce", { method: "PUT", body: { feature: f.feature, status: on ? "active" : "inactive" } }, on ? "com.activated" : "com.deactivated")}
                />
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
