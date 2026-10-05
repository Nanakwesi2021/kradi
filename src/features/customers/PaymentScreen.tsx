"use client";

import { useEffect, useState } from "react";
import { markFlowStart } from "@/client/metrics";
import { Button } from "@/components/ui/Button";
import { Header } from "@/components/ui/Header";
import { Icon } from "@/components/ui/Icon";
import { Money } from "@/components/ui/Money";
import { deviceId, newOperationId } from "@/client/api";
import { useI18n } from "@/i18n/client";
import { formatMoney } from "@/lib/money";
import { AmountDisplay, Keypad, useKeypad } from "@/features/sale/Keypad";
import type { LedgerResultView } from "@/features/sale/types";
import { useMoneySubmit } from "@/features/sale/useMoneySubmit";

const PRESETS_MINOR = [10_000, 5_000, 2_000];

/** M15: record a cash repayment. Presets: everything owed, then round amounts below it. */
export function PaymentScreen({ accountId, name, balanceMinor }: { accountId: string; name: string; balanceMinor: number }) {
  const { t, locale } = useI18n();
  const kp = useKeypad(0);
  const [operationId] = useState(newOperationId);
  const { submit, busy, error } = useMoneySubmit();
  const amount = kp.total;
  const exceeds = amount > balanceMinor;
  const remaining = balanceMinor - amount;
  const presets = PRESETS_MINOR.filter((p) => p < balanceMinor).slice(0, 2);
  useEffect(() => markFlowStart("payment"), []);
  const record = () => {
    if (amount <= 0 || exceeds || busy) return;
    void submit({
      kind: "payment",
      path: `/api/accounts/${accountId}/payment`,
      accountId,
      body: { amountMinor: amount, method: "cash", operationId, notify: true, deviceId: deviceId(), clientRecordedAt: new Date().toISOString() },
      display: { customerName: name, lastKnownBalanceMinor: balanceMinor },
      onPosted: (d) => `/m/tx/${(d as LedgerResultView).transaction.id}`,
    });
  };

  return (
    <>
      <Header title={t("payment.title", { name })} backHref={`/m/customers/${accountId}`} backLabel={t("common.back")} />
      <div className="amount-display">
        <p className="t2" style={{ margin: 0 }}>
          {t("payment.owes", { name, amount: "" }).trim()} <Money minor={balanceMinor} locale={locale} className="t1" />
        </p>
        <AmountDisplay state={kp.state} tone="pay" />
        {balanceMinor > 0 ? (
          <div className="chips" style={{ justifyContent: "center" }}>
            <button type="button" className="chip" aria-pressed={amount === balanceMinor} onClick={() => kp.set(balanceMinor)}>
              {t("payment.all", { amount: formatMoney(balanceMinor, locale, { currency: false }) })}
            </button>
            {presets.map((p) => (
              <button key={p} type="button" className="chip num" aria-pressed={amount === p} onClick={() => kp.set(p)}>
                {formatMoney(p, locale, { currency: false }).replace(/[.,]00$/, "")}
              </button>
            ))}
          </div>
        ) : (
          <p className="t2">{t("payment.nothingOwed", { name })}</p>
        )}
        {exceeds ? (
          <p className="field-error" role="alert">
            <Icon name="alert" size={16} />
            {t("payment.exceeds", { name, amount: formatMoney(balanceMinor, locale) })}
          </p>
        ) : amount > 0 ? (
          <p className="t2" style={{ margin: 0 }} aria-live="polite">
            {t("payment.willRemain", { amount: formatMoney(remaining, locale) })}
          </p>
        ) : null}
      </div>
      {/* Method is explicit. Only cash is enabled until a provider is approved (card, mobile money… exist in the model only). */}
      <p className="cap" style={{ margin: "0 16px 8px", display: "flex", alignItems: "center", gap: 6, justifyContent: "center" }}>
        <Icon name="cash" size={16} />
        {t("payment.methodCash")}
      </p>
      <Keypad onKey={kp.press} disabled={busy} onSubmit={record} />
      {error ? (
        <p className="banner bg-err" role="alert">
          <Icon name="alert" size={20} />
          {t(`errors.${error.code}`)}
        </p>
      ) : null}
      <div className="foot" style={{ paddingTop: 8 }}>
        <Button
          variant="pay"
          disabled={amount <= 0 || exceeds}
          loading={busy}
          loadingLabel={t("common.sending")}
          onClick={record}
        >
          {t("payment.submit", { amount: formatMoney(amount, locale) })}
        </Button>
      </div>
    </>
  );
}
