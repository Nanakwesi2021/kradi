"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "@/client/api";
import { Button } from "@/components/ui/Button";
import { ChipGroup, Switch, TextField } from "@/components/ui/Fields";
import { Icon } from "@/components/ui/Icon";
import { useI18n } from "@/i18n/client";
import { formatMoney } from "@/lib/money";

/** Preset limits in centimes (200 / 500 / 1 000 MAD) or unlimited. */
export const LIMIT_PRESETS_MINOR: (number | null)[] = [20_000, 50_000, 100_000, null];

/** M04: shop name, owner first name, optional area, default limit, SMS toggle. */
export function OnboardingForm() {
  const { t, locale } = useI18n();
  const router = useRouter();
  const [shopName, setShopName] = useState("");
  const [ownerName, setOwnerName] = useState("");
  const [area, setArea] = useState("");
  const [limit, setLimit] = useState<number | null>(50_000);
  const [notify, setNotify] = useState(true);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    const e: Record<string, string> = {};
    if (shopName.trim().length < 2) e.shopName = t("validation.name");
    if (ownerName.trim().length < 2) e.ownerName = t("validation.name");
    setErrors(e);
    if (Object.keys(e).length) return;
    setBusy(true);
    setError(null);
    const r = await api("/api/shops", {
      body: { shopName: shopName.trim(), ownerName: ownerName.trim(), area: area.trim() || undefined, defaultCreditLimitMinor: limit, notifyCustomers: notify },
    });
    if (!r.ok) {
      setBusy(false);
      if (r.code === "CONFLICT") {
        router.replace("/m");
        return;
      }
      setError(t(`errors.${r.code}`));
      return;
    }
    router.replace("/m");
    router.refresh();
  };

  return (
    <form
      className="stack"
      style={{ flex: 1 }}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div className="scroll" style={{ paddingTop: 64, gap: 20 }}>
        <div className="stack-sm">
          <p className="cap" style={{ margin: 0 }}>
            {t("auth.step", { n: 3 })}
          </p>
          <h1 className="h1">{t("onboarding.title")}</h1>
        </div>
        <TextField label={t("onboarding.shopName")} value={shopName} onChange={(e) => setShopName(e.target.value)} error={errors.shopName} autoFocus maxLength={60} />
        <TextField label={t("onboarding.ownerName")} value={ownerName} onChange={(e) => setOwnerName(e.target.value)} error={errors.ownerName} autoComplete="given-name" maxLength={60} />
        <TextField
          label={
            <>
              {t("onboarding.area")} <span className="cap" style={{ fontWeight: 400 }}>({t("common.optional")})</span>
            </>
          }
          value={area}
          onChange={(e) => setArea(e.target.value)}
          maxLength={80}
        />
        <div>
          <ChipGroup
            label={t("onboarding.defaultLimit")}
            value={limit}
            onChange={setLimit}
            options={LIMIT_PRESETS_MINOR.map((v) => ({ value: v, label: v === null ? t("common.unlimited") : formatMoney(v, locale, { currency: false }).replace(/[.,]00$/, "") }))}
          />
          <p className="cap" style={{ margin: "6px 0 0" }}>
            {t("onboarding.defaultLimitHelp")}
          </p>
        </div>
        <div className="card pad">
          <Switch checked={notify} onChange={setNotify} label={t("onboarding.notify")} help={t("onboarding.notifyHelp")} />
        </div>
        {error ? (
          <p className="banner bg-err rounded" role="alert">
            <Icon name="alert" size={20} />
            {error}
          </p>
        ) : null}
      </div>
      <div className="foot">
        <Button type="submit" loading={busy}>
          {t("onboarding.submit")}
        </Button>
      </div>
    </form>
  );
}
