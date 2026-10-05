"use client";

import { useState } from "react";
import { api, newOperationId } from "@/client/api";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Header } from "@/components/ui/Header";
import { Icon } from "@/components/ui/Icon";
import { Option, TextField } from "@/components/ui/Fields";
import { Money } from "@/components/ui/Money";
import { Sheet } from "@/components/ui/Sheet";
import { useI18n } from "@/i18n/client";
import { formatMoney, parseAmountToMinor } from "@/lib/money";

type Choice = "all" | "p1" | "p2" | "other";
type Method = "shop" | "online";

/**
 * C05. Pay in the shop (the merchant records it) or online through the
 * configured provider. Before paying, the screen states balance, payment,
 * what will remain and the method (Phase 5 §25). Starting an online payment
 * changes nothing: the balance moves only when the provider confirms it.
 * Without a provider the online option is shown as not available.
 */
export function CustomerPay({
  accountId,
  shopName,
  balanceMinor,
  digitalAvailable,
  testMode,
}: {
  accountId: string;
  shopName: string;
  balanceMinor: number;
  digitalAvailable: boolean;
  testMode: boolean;
}) {
  const { t, locale } = useI18n();
  const presets = [10_000, 5_000].filter((p) => p < balanceMinor);
  const [choice, setChoice] = useState<Choice>("all");
  const [other, setOther] = useState("");
  const [method, setMethod] = useState<Method>("shop");
  const [showInstruction, setShowInstruction] = useState(false);
  const [idempotencyKey] = useState(newOperationId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const amount =
    choice === "all" ? balanceMinor : choice === "p1" ? (presets[0] ?? 0) : choice === "p2" ? (presets[1] ?? 0) : (parseAmountToMinor(other) ?? 0);
  const valid = amount > 0 && amount <= balanceMinor;

  const payOnline = async () => {
    setBusy(true);
    setError(null);
    const r = await api<{ id: string; checkoutUrl: string | null }>("/api/me/payments", { body: { accountId, amountMinor: amount, idempotencyKey } });
    if (!r.ok) {
      setBusy(false);
      setError(r.network ? t("errors.NETWORK") : t(`errors.${r.code}`));
      return;
    }
    // The provider's page (or the sandbox page in development); it returns to the status page.
    window.location.assign(r.data.checkoutUrl ?? `/c/a/${accountId}/payments/${r.data.id}`);
  };

  return (
    <>
      <Header title={t("cust.payTitle", { shop: shopName })} backHref={`/c/a/${accountId}`} backLabel={t("common.back")} />
      <div className="scroll" style={{ gap: 12 }}>
        <p className="t2" style={{ margin: 0 }}>
          {t("cust.youOwe")} <Money minor={balanceMinor} locale={locale} className="t1" />
        </p>
        <div role="radiogroup" aria-label={t("cust.howMuch")} className="stack-sm">
          <h2 className="sec">{t("cust.howMuch")}</h2>
          <Option checked={choice === "all"} onSelect={() => setChoice("all")}>
            <span className="grow t1">{t("cust.payAll")}</span>
            <Money minor={balanceMinor} locale={locale} className="t1" />
          </Option>
          {presets.map((p, i) => (
            <Option key={p} checked={choice === (i === 0 ? "p1" : "p2")} onSelect={() => setChoice(i === 0 ? "p1" : "p2")}>
              <span className="grow t1">{t("cust.payPart")}</span>
              <Money minor={p} locale={locale} className="t1" />
            </Option>
          ))}
          <Option checked={choice === "other"} onSelect={() => setChoice("other")}>
            <span className="grow t1">{t("cust.payOther")}</span>
          </Option>
          {choice === "other" ? (
            <TextField
              label={t("sale.amountLabel")}
              inputMode="decimal"
              value={other}
              onChange={(e) => setOther(e.target.value)}
              error={other && !valid ? t("payment.exceeds", { name: "", amount: formatMoney(balanceMinor, locale) }).trim() : null}
              className="num"
              autoFocus
            />
          ) : null}
        </div>
        <div role="radiogroup" aria-label={t("cust.how")} className="stack-sm" style={{ marginTop: 8 }}>
          <h2 className="sec">{t("cust.how")}</h2>
          <Option checked={method === "shop"} onSelect={() => setMethod("shop")}>
            <Icon name="store" />
            <span className="grow">
              <span className="t1">{t("cust.methodShop")}</span>
              <span className="cap" style={{ display: "block" }}>
                {t("cust.methodShopHelp")}
              </span>
            </span>
          </Option>
          <Option checked={method === "online"} onSelect={() => setMethod("online")} disabled={!digitalAvailable}>
            <Icon name="card" />
            <span className="grow">
              <span className="t1">{t("payments.methodOnline")}</span>
              <span className="cap" style={{ display: "block" }}>
                {digitalAvailable ? `${t("cust.methodCard")} · ${t("cust.methodMobile")}` : t("payments.notConfigured")}
              </span>
            </span>
            {digitalAvailable && testMode ? <Badge tone="warn">{t("payments.testMode")}</Badge> : null}
          </Option>
        </div>
      </div>
      <div className="foot">
        {valid ? (
          <div className="card" style={{ padding: "2px 14px" }} aria-live="polite">
            <div className="kv">
              <span className="k">{t("payments.balance")}</span>
              <Money minor={balanceMinor} locale={locale} />
            </div>
            <div className="kv">
              <span className="k">{t("payments.payment")}</span>
              <Money minor={amount} locale={locale} sign="-" className="t1 c-pay" />
            </div>
            <div className="kv">
              <span className="k">{t("payments.remaining")}</span>
              <Money minor={balanceMinor - amount} locale={locale} className="t1" />
            </div>
            <div className="kv">
              <span className="k">{t("payments.method")}</span>
              <span>{method === "online" ? t("payments.methodOnline") : t("payments.methodShop")}</span>
            </div>
          </div>
        ) : null}
        {error ? (
          <p className="banner bg-err rounded" role="alert">
            <Icon name="alert" size={20} />
            {error}
          </p>
        ) : null}
        <Button disabled={!valid} loading={busy} loadingLabel={t("payments.starting")} onClick={() => (method === "online" ? void payOnline() : setShowInstruction(true))}>
          {t("payments.confirm", { amount: formatMoney(amount, locale) })}
        </Button>
      </div>
      {showInstruction ? (
        <Sheet open onClose={() => setShowInstruction(false)} labelledBy="pay-shop">
          <span className="ic-c bg-neutral">
            <Icon name="store" />
          </span>
          <h2 className="h2" id="pay-shop">
            {t("cust.methodShop")}
          </h2>
          <p className="p" style={{ color: "var(--ink)" }}>
            {t("cust.payShopInstruction", { amount: formatMoney(amount, locale) })}
          </p>
          <Button onClick={() => setShowInstruction(false)}>{t("common.done")}</Button>
        </Sheet>
      ) : null}
    </>
  );
}
