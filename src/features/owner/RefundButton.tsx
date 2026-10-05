"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "@/client/api";
import { Button } from "@/components/ui/Button";
import { Sheet } from "@/components/ui/Sheet";
import { useToast } from "@/components/ui/Toast";
import { useI18n } from "@/i18n/client";
import { formatMoney } from "@/lib/money";

/** Owner: refund an online payment through the provider (confirmation required). */
export function RefundButton({ paymentId, amountMinor }: { paymentId: string; amountMinor: number }) {
  const { t, locale } = useI18n();
  const toast = useToast();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    const r = await api(`/api/payments/${paymentId}/refund`, { body: {} });
    setBusy(false);
    setOpen(false);
    if (r.ok) {
      toast(t("payments.refunded"));
      router.refresh();
    } else toast(r.network ? t("errors.NETWORK") : t(`errors.${r.code}`), "error");
  };
  return (
    <>
      <button type="button" className="btn b-text sm" style={{ minHeight: 44 }} onClick={() => setOpen(true)}>
        {t("payments.refund")}
      </button>
      {open ? (
        <Sheet open onClose={() => setOpen(false)} labelledBy="refund-title" role="alertdialog" busy={busy}>
          <h2 className="h2" id="refund-title">
            {t("payments.refund")}
          </h2>
          <p className="t2" style={{ margin: 0 }}>
            {t("payments.refundConfirm", { amount: formatMoney(amountMinor, locale) })}
          </p>
          <Button onClick={() => void go()} loading={busy}>
            {t("payments.refund")}
          </Button>
          <Button variant="ghost" onClick={() => setOpen(false)} disabled={busy}>
            {t("common.cancel")}
          </Button>
        </Sheet>
      ) : null}
    </>
  );
}
