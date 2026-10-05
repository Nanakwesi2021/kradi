"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { api, newOperationId, trackEvent } from "@/client/api";
import { useSync } from "@/client/offline/SyncProvider";
import type { SyncOp } from "@/client/offline/model";
import { ConfirmCreditSheet } from "@/features/sale/ConfirmCreditSheet";
import { localAccountView } from "@/features/offline/localAccounts";
import { flowElapsedMs, markFlowStart } from "@/client/metrics";
import { Button } from "@/components/ui/Button";
import { ChipGroup, Switch, TextField } from "@/components/ui/Fields";
import { Icon } from "@/components/ui/Icon";
import { Money } from "@/components/ui/Money";
import { initials } from "@/components/ui/Rows";
import { useI18n } from "@/i18n/client";
import { LOCALES, LOCALE_META, type Locale } from "@/i18n/config";
import { formatMoney } from "@/lib/money";
import { normalizeMoroccanMobile } from "@/lib/phone";
import { LIMIT_PRESETS_MINOR } from "@/features/onboarding/OnboardingForm";

interface Existing {
  id: string;
  name: string;
  balanceMinor: number;
}
interface Similar extends Existing {
  phoneEnd: string;
}

/**
 * M11 + M12. Two fields; the limit defaults to the shop default. Staff
 * cannot pick another limit (server-enforced; the chips are hidden for them).
 * A phone already in the carnet is a hard stop with a link to that account.
 */
export function NewCustomerForm({
  defaultLimitMinor,
  canChooseLimit,
  notifyDefault,
  initialName,
  continueAmountMinor,
}: {
  defaultLimitMinor: number | null;
  canChooseLimit: boolean;
  notifyDefault: boolean;
  initialName: string;
  continueAmountMinor: number | null;
}) {
  const { t, locale } = useI18n();
  const router = useRouter();
  const [name, setName] = useState(initialName);
  const [phone, setPhone] = useState("");
  const [limit, setLimit] = useState<number | null>(defaultLimitMinor);
  const [notify, setNotify] = useState(notifyDefault);
  const [errors, setErrors] = useState<{ name?: string; phone?: string }>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [duplicate, setDuplicate] = useState<Existing | null>(null);
  const [similar, setSimilar] = useState<Similar[] | null>(null);
  const [notes, setNotes] = useState("");
  const [language, setLanguage] = useState<Locale>(locale);
  // Phase 6 §12: the creation's idempotency key, also used if it has to wait offline.
  const [operationId] = useState(newOperationId);
  const sync = useSync();
  const [savedOffline, setSavedOffline] = useState<SyncOp | null>(null);
  useEffect(() => markFlowStart("create_customer"), []);

  const submit = async (allowSimilar = false) => {
    const e: typeof errors = {};
    if (name.trim().length < 2) e.name = t("validation.name");
    const e164 = normalizeMoroccanMobile(phone);
    if (!e164) e.phone = t("validation.phone");
    setErrors(e);
    if (Object.keys(e).length || !e164) return;
    setBusy(true);
    setError(null);
    setDuplicate(null);
    setSimilar(null);
    const body = {
      name: name.trim(),
      phone: e164,
      notify,
      allowSimilar,
      language,
      ...(notes.trim() ? { notes: notes.trim() } : {}),
      ...(canChooseLimit ? { creditLimitMinor: limit } : {}),
    };
    const r = await api<{ id: string }>("/api/customers", { body });
    if (!r.ok && r.network) {
      // No answer: saved on this phone with its operation id. The server
      // checks ownership, phone, duplicates and similar names when it syncs.
      sync.reportNetworkFailure();
      const op = await sync.enqueue({
        kind: "createCustomer",
        operationId,
        body: { ...body, operationId },
        display: { customerName: body.name, phoneEnd: e164.slice(-4) },
      });
      setBusy(false);
      if (!op) {
        setError(sync.storage ? t("offline.graceExpired") : t("offline.storageUnavailable"));
        return;
      }
      trackEvent("offline_transaction_queued", { flow: "create_customer" });
      if (continueAmountMinor) setSavedOffline(op);
      else router.replace(`/m/pending/${operationId}`);
      return;
    }
    if (r.ok) {
      const ms = flowElapsedMs("create_customer");
      trackEvent("flow_completed", { flow: "create_customer", ...(ms !== null ? { ms } : {}), similar_confirmed: allowSimilar });
      router.replace(continueAmountMinor ? `/m/sale/customer?amount=${continueAmountMinor}&account=${r.data.id}` : `/m/customers/${r.data.id}`);
      router.refresh();
      return;
    }
    setBusy(false);
    if (r.code === "SIMILAR_CUSTOMER") {
      setSimilar((r.details?.candidates as Similar[] | undefined) ?? []);
      return;
    }
    if (r.code === "DUPLICATE_CUSTOMER") {
      setDuplicate((r.details?.existing as Existing | null) ?? null);
      setErrors({ phone: t("customer.duplicateTitle") });
      return;
    }
    if (r.code === "VALIDATION") {
      const f = r.fields ?? {};
      setErrors({ name: f.name ? t("validation.name") : undefined, phone: f.phone ? t("validation.phone") : undefined });
      return;
    }
    setError(t(`errors.${r.code}`));
  };

  const limitLabel = (v: number | null) => (v === null ? t("common.unlimited") : formatMoney(v, locale, { currency: false }).replace(/[.,]00$/, ""));

  return (
    <form
      className="stack"
      style={{ flex: 1 }}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void submit(false);
      }}
    >
      <div className="scroll" style={{ gap: 20 }}>
        <TextField
          label={t("customer.name")}
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            setSimilar(null);
          }}
          error={errors.name}
          autoComplete="off"
          autoFocus
          maxLength={60}
        />
        <TextField
          label={t("customer.phone")}
          prefix="+212"
          type="tel"
          inputMode="tel"
          autoComplete="off"
          value={phone}
          onChange={(e) => {
            setPhone(e.target.value);
            setDuplicate(null);
          }}
          error={errors.phone}
          help={t("customer.phoneHelp")}
          className="num"
        />
        {duplicate ? (
          <div className="card" role="alert" style={{ border: "2px solid var(--warn)", overflow: "hidden" }}>
            <p className="banner bg-warn" style={{ margin: 0 }}>
              <Icon name="alert" size={20} />
              {t("customer.duplicateTitle")}
            </p>
            <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "12px 16px" }}>
              <span className="av" aria-hidden="true">
                {initials(duplicate.name)}
              </span>
              <div className="grow t1">{duplicate.name}</div>
              <Money minor={duplicate.balanceMinor} locale={locale} className="t1" />
            </div>
            <div style={{ padding: "0 16px 16px" }}>
              <Link className="btn b-ink sm" href={`/m/customers/${duplicate.id}`}>
                {t("customer.duplicateOpen", { name: duplicate.name })}
              </Link>
            </div>
            <p className="cap" style={{ margin: 0, padding: "0 16px 14px" }}>
              {t("customer.duplicateHelp")}
            </p>
          </div>
        ) : null}
        {similar && similar.length ? (
          <div className="card" role="alert" style={{ border: "2px solid var(--warn)", overflow: "hidden" }}>
            <p className="banner bg-warn" style={{ margin: 0 }}>
              <Icon name="alert" size={20} />
              {t("customer.similarTitle")}
            </p>
            <p className="t2" style={{ margin: 0, padding: "10px 16px 0" }}>
              {t("customer.similarBody")}
            </p>
            {similar.map((c) => (
              <div key={c.id} style={{ display: "flex", alignItems: "center", gap: 12, padding: "12px 16px" }}>
                <span className="av" aria-hidden="true">
                  {initials(c.name)}
                </span>
                <div className="grow">
                  <div className="t1">{c.name}</div>
                  <div className="cap">
                    <bdi dir="ltr">{t("customer.phoneEnd", { digits: c.phoneEnd })}</bdi>
                  </div>
                </div>
                <Link className="btn b-ink sm" href={`/m/customers/${c.id}`}>
                  {t("customer.similarIsHim")}
                </Link>
              </div>
            ))}
            <div style={{ padding: "0 16px 16px" }}>
              <Button variant="ghost" size="sm" loading={busy} onClick={() => void submit(true)}>
                {t("customer.similarOther")}
              </Button>
            </div>
          </div>
        ) : null}
        <TextField label={`${t("customer.notes")} (${t("common.optional")})`} value={notes} onChange={(e) => setNotes(e.target.value)} help={t("customer.notesHelp")} maxLength={200} />
        <div>
          <ChipGroup
            label={t("customer.messageLanguage")}
            value={language}
            onChange={setLanguage}
            options={LOCALES.map((l) => ({ value: l, label: LOCALE_META[l].nativeName }))}
          />
          <p className="cap" style={{ margin: "6px 0 0" }}>
            {t("customer.messageLanguageHelp")}
          </p>
        </div>
        {canChooseLimit ? (
          <ChipGroup label={t("customer.creditLimit")} value={limit} onChange={setLimit} options={LIMIT_PRESETS_MINOR.map((v) => ({ value: v, label: limitLabel(v) }))} />
        ) : (
          <div>
            <p className="lbl">{t("customer.creditLimit")}</p>
            <p className="t2" style={{ margin: 0 }}>
              {defaultLimitMinor === null ? t("common.unlimited") : formatMoney(defaultLimitMinor, locale)}
            </p>
          </div>
        )}
        <div className="card pad">
          <Switch checked={notify} onChange={setNotify} label={t("customer.notify", { name: name.trim().split(" ")[0] || "…" })} help={t("customer.notifyHelp")} />
        </div>
        {error ? (
          <p className="banner bg-err rounded" role="alert">
            <Icon name="alert" size={20} />
            {error}
          </p>
        ) : null}
      </div>
      <div className="foot">
        <Button type="submit" loading={busy} disabled={Boolean(duplicate) || Boolean(similar?.length) || Boolean(savedOffline)}>
          {t("customer.create")}
        </Button>
      </div>
      {savedOffline && continueAmountMinor ? (
        // Offline with an amount waiting: confirm the credit right here, for
        // the customer that exists only on this phone (no page to load).
        <ConfirmCreditSheet
          account={localAccountView(savedOffline, defaultLimitMinor)}
          amountMinor={continueAmountMinor}
          canOverride={false}
          notifyDefault={notify}
          onClose={() => router.replace(`/m/pending/${savedOffline.operationId}`)}
          onChangeAmount={() => router.replace(`/m/pending/${savedOffline.operationId}`)}
        />
      ) : null}
    </form>
  );
}
