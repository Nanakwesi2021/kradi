"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api } from "@/client/api";
import { Badge } from "@/components/ui/Badge";
import { Button, LinkButton } from "@/components/ui/Button";
import { Icon, type IconName } from "@/components/ui/Icon";
import { BigMoney } from "@/components/ui/Money";
import { useI18n } from "@/i18n/client";
import type { TKey } from "@/i18n/translate";
import { formatMoney } from "@/lib/money";

export interface PaymentStatusView {
  id: string;
  accountId: string;
  shopName: string;
  amountMinor: number;
  status: "initiated" | "pending" | "processing" | "succeeded" | "failed" | "cancelled" | "expired" | "refunded";
  testMode: boolean;
  checkoutUrl: string | null;
  ledgerTransactionId: string | null;
  ledgerReference: string | null;
  balanceMinor: number;
}

const OPEN = new Set(["initiated", "pending", "processing"]);
const UI: Record<PaymentStatusView["status"], { icon: IconName; tone: "sync" | "pay" | "err" | "neutral"; title: TKey; body?: TKey }> = {
  initiated: { icon: "clock", tone: "sync", title: "payments.processingTitle", body: "payments.processingBody" },
  pending: { icon: "clock", tone: "sync", title: "payments.processingTitle", body: "payments.processingBody" },
  processing: { icon: "clock", tone: "sync", title: "payments.processingTitle", body: "payments.processingBody" },
  succeeded: { icon: "check", tone: "pay", title: "payments.succeededTitle" },
  failed: { icon: "x", tone: "err", title: "payments.failedTitle", body: "payments.failedBody" },
  cancelled: { icon: "x", tone: "neutral", title: "payments.cancelledTitle", body: "payments.failedBody" },
  expired: { icon: "clock", tone: "neutral", title: "payments.expiredTitle", body: "payments.expiredBody" },
  refunded: { icon: "undo", tone: "neutral", title: "payments.refundedTitle" },
};

/**
 * Every payment state is visible (Phase 5 §23). The page asks the server,
 * which asks the provider; it never decides the outcome itself. Success is
 * shown only once the ledger has the payment (with its KREDI reference).
 */
export function PaymentStatus({ initial }: { initial: PaymentStatusView }) {
  const { t, locale } = useI18n();
  const [p, setP] = useState(initial);
  const [retrying, setRetrying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!OPEN.has(p.status)) return;
    const id = setInterval(async () => {
      const r = await api<PaymentStatusView>(`/api/me/payments/${p.id}`);
      if (r.ok) setP(r.data);
    }, 3_000);
    return () => clearInterval(id);
  }, [p.id, p.status]);

  const retry = async () => {
    setRetrying(true);
    setError(null);
    const r = await api<PaymentStatusView>(`/api/me/payments/${p.id}/retry`, { body: {} });
    setRetrying(false);
    if (!r.ok) {
      setError(r.network ? t("errors.NETWORK") : t(`errors.${r.code}`));
      return;
    }
    if (r.data.checkoutUrl) window.location.assign(r.data.checkoutUrl);
    else setP(r.data);
  };

  // A provider success is only "done" for the customer once the ledger shows it.
  const ui = UI[p.status];
  const amount = formatMoney(p.amountMinor, locale);
  return (
    <>
      <div className="center-col" style={{ paddingTop: 48 }} role="status" aria-live="polite">
        <span className={`ic-round bg-${ui.tone}`}>
          <Icon name={ui.icon} size={40} stroke={2.4} />
        </span>
        <h1 className="h1">{t(ui.title)}</h1>
        <BigMoney minor={p.amountMinor} locale={locale} className="amtbig c-pay" />
        <p className="t2" style={{ margin: 0 }}>
          {p.status === "succeeded"
            ? t("payments.succeededBody", { amount, shop: p.shopName, balance: formatMoney(p.balanceMinor, locale) })
            : ui.body
              ? t(ui.body)
              : null}
        </p>
        {p.ledgerReference ? (
          <p className="cap" style={{ margin: 0 }}>
            {t("receipt.reference")} <span className="mono">{p.ledgerReference}</span>
          </p>
        ) : null}
        {p.testMode ? <Badge tone="warn">{t("payments.testMode")}</Badge> : null}
        {error ? (
          <p className="banner bg-err rounded" role="alert">
            <Icon name="alert" size={20} />
            {error}
          </p>
        ) : null}
      </div>
      <div className="foot">
        {p.status === "succeeded" && p.ledgerTransactionId ? (
          <LinkButton href={`/c/a/${p.accountId}/tx/${p.ledgerTransactionId}`}>{t("payments.viewReceipt")}</LinkButton>
        ) : null}
        {p.status === "pending" && p.checkoutUrl ? <LinkButton href={p.checkoutUrl}>{t("payments.confirm", { amount })}</LinkButton> : null}
        {p.status === "failed" || p.status === "expired" || p.status === "cancelled" ? (
          <Button onClick={() => void retry()} loading={retrying}>
            {t("payments.retry")}
          </Button>
        ) : null}
        <Link className="btn b-ghost" href={`/c/a/${p.accountId}`}>
          {t("payments.backToAccount")}
        </Link>
      </div>
    </>
  );
}
