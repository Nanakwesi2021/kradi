"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "@/client/api";
import { Button, LinkButton } from "@/components/ui/Button";
import { ChipGroup } from "@/components/ui/Fields";
import { Icon } from "@/components/ui/Icon";
import { Sheet } from "@/components/ui/Sheet";
import { useToast } from "@/components/ui/Toast";
import { useI18n } from "@/i18n/client";
import type { TKey } from "@/i18n/translate";
import { formatMoney } from "@/lib/money";
import { LIMIT_PRESETS_MINOR } from "@/features/onboarding/OnboardingForm";

/** M14 secondary actions: reminder (queued SMS) and credit limit (owner/manager). */
export function ProfileActions({
  accountId,
  name,
  balanceMinor,
  limitMinor,
  canChangeLimit,
}: {
  accountId: string;
  name: string;
  balanceMinor: number;
  limitMinor: number | null;
  canChangeLimit: boolean;
}) {
  const { t, locale } = useI18n();
  const toast = useToast();
  const router = useRouter();
  const [reminding, setReminding] = useState(false);
  const [limitOpen, setLimitOpen] = useState(false);
  const [limit, setLimit] = useState<number | null>(limitMinor);
  const [saving, setSaving] = useState(false);

  const remind = async () => {
    setReminding(true);
    const r = await api(`/api/accounts/${accountId}/reminder`, { body: {} });
    setReminding(false);
    if (r.ok) toast(t("customer.reminderQueued", { name }));
    else if (r.code === "VALIDATION" && r.fields?.reminder) toast(t("intel.reminderNot", { reason: t(`intel.r_${r.fields.reminder}` as TKey) }), "error");
    else toast(r.code === "VALIDATION" ? t("payment.nothingOwed", { name }) : t(`errors.${r.code}`), "error");
  };

  const saveLimit = async () => {
    setSaving(true);
    const r = await api(`/api/accounts/${accountId}/limit`, { method: "PATCH", body: { creditLimitMinor: limit } });
    setSaving(false);
    if (!r.ok) {
      toast(t(`errors.${r.code}`), "error");
      return;
    }
    setLimitOpen(false);
    toast(t("customer.limitSaved"));
    router.refresh();
  };

  const presets = Array.from(new Set([...LIMIT_PRESETS_MINOR, limitMinor]));
  return (
    <>
      <div style={{ display: "grid", gridTemplateColumns: `repeat(${canChangeLimit ? 3 : 2}, minmax(0, 1fr))`, gap: 8 }}>
        <Button variant="ghost" size="tile" onClick={() => void remind()} loading={reminding} disabled={balanceMinor <= 0}>
          <Icon name="send" size={20} />
          {t("customer.reminder")}
        </Button>
        {canChangeLimit ? (
          <Button variant="ghost" size="tile" onClick={() => setLimitOpen(true)}>
            <Icon name="sliders" size={20} />
            {t("customer.limitAction")}
          </Button>
        ) : null}
        <LinkButton variant="ghost" size="tile" href={`/m/customers/${accountId}/history`}>
          <Icon name="receipt" size={20} />
          {t("customer.history")}
        </LinkButton>
      </div>
      {limitOpen ? (
        <Sheet open onClose={() => setLimitOpen(false)} labelledBy="limit-title" busy={saving}>
          <h2 className="h2" id="limit-title">
            {t("customer.changeLimitTitle", { name })}
          </h2>
          <ChipGroup
            label={t("customer.creditLimit")}
            hideLabel
            value={limit}
            onChange={setLimit}
            options={presets.map((v) => ({ value: v, label: v === null ? t("common.unlimited") : formatMoney(v, locale, { currency: false }).replace(/[.,]00$/, "") }))}
          />
          {limit !== null && limit < balanceMinor ? (
            <p className="banner bg-warn rounded" role="alert">
              <Icon name="alert" size={20} />
              {t("customer.limitBelowBalance", { name, amount: formatMoney(balanceMinor, locale) })}
            </p>
          ) : null}
          <Button onClick={() => void saveLimit()} loading={saving}>
            {t("common.save")}
          </Button>
        </Sheet>
      ) : null}
    </>
  );
}
