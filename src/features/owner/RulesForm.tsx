"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "@/client/api";
import { ChipGroup, Switch } from "@/components/ui/Fields";
import { useToast } from "@/components/ui/Toast";
import { useI18n } from "@/i18n/client";
import { formatMoney } from "@/lib/money";
import { LIMIT_PRESETS_MINOR } from "@/features/onboarding/OnboardingForm";

interface Rules {
  defaultCreditLimitMinor: number | null;
  overdueAfterDays: number;
  allowOwnerOverLimit: boolean;
  notifyCustomers: boolean;
}

/** M23: every change saves immediately; on failure the control reverts and says why. */
export function RulesForm({ initial }: { initial: Rules }) {
  const { t, locale } = useI18n();
  const toast = useToast();
  const router = useRouter();
  const [rules, setRules] = useState(initial);

  const save = async (patch: Partial<Rules>) => {
    const before = rules;
    setRules({ ...rules, ...patch });
    const r = await api("/api/shops/settings", { method: "PATCH", body: patch });
    if (!r.ok) {
      setRules(before);
      toast(t(`errors.${r.code}`), "error");
      return;
    }
    toast(t("rules.saved"));
    router.refresh();
  };

  const presets = Array.from(new Set([...LIMIT_PRESETS_MINOR, initial.defaultCreditLimitMinor]));
  return (
    <div className="scroll" style={{ gap: 18 }}>
      <ChipGroup
        label={t("rules.defaultLimit")}
        value={rules.defaultCreditLimitMinor}
        onChange={(v) => void save({ defaultCreditLimitMinor: v })}
        options={presets.map((v) => ({ value: v, label: v === null ? t("common.unlimited") : formatMoney(v, locale, { currency: false }).replace(/[.,]00$/, "") }))}
      />
      <div>
        <ChipGroup
          label={t("rules.overdueAfter")}
          value={rules.overdueAfterDays}
          onChange={(v) => void save({ overdueAfterDays: v })}
          options={[15, 30, 60].map((n) => ({ value: n, label: t("rules.days", { n }) }))}
        />
        <p className="cap" style={{ margin: "6px 0 0" }}>
          {t("rules.overdueHelp")}
        </p>
      </div>
      <div className="list">
        <div className="row static">
          <div className="grow">
            <Switch checked={rules.allowOwnerOverLimit} onChange={(v) => void save({ allowOwnerOverLimit: v })} label={t("rules.overLimit")} help={t("rules.overLimitHelp")} />
          </div>
        </div>
        <div className="row static">
          <div className="grow">
            <Switch checked={rules.notifyCustomers} onChange={(v) => void save({ notifyCustomers: v })} label={t("rules.notify")} help={t("rules.notifyHelp")} />
          </div>
        </div>
      </div>
    </div>
  );
}
