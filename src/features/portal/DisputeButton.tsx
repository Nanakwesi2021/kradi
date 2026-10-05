"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "@/client/api";
import { Button } from "@/components/ui/Button";
import { Option, TextField } from "@/components/ui/Fields";
import { Icon } from "@/components/ui/Icon";
import { Sheet } from "@/components/ui/Sheet";
import { useToast } from "@/components/ui/Toast";
import { useI18n } from "@/i18n/client";

type Reason = "not_mine" | "wrong_amount" | "payment_missing";

/** C11: a customer can flag a line; nothing financial changes until the shop corrects it. */
export function DisputeButton({ accountId, transactionId }: { accountId: string; transactionId: string }) {
  const { t } = useI18n();
  const toast = useToast();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<Reason>("wrong_amount");
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = async () => {
    setBusy(true);
    setError(null);
    const r = await api(`/api/me/accounts/${accountId}/transactions/${transactionId}/disputes`, {
      body: { reason, ...(comment.trim() ? { comment: comment.trim() } : {}) },
    });
    setBusy(false);
    if (!r.ok) {
      setError(t(`errors.${r.code}`));
      return;
    }
    setOpen(false);
    toast(t("cust.reportSent"));
    router.refresh();
  };
  const labels: Record<Reason, string> = {
    not_mine: t("cust.reportNotMine"),
    wrong_amount: t("cust.reportAmount"),
    payment_missing: t("cust.reportPaid"),
  };
  return (
    <>
      <div className="foot">
        <Button variant="ghost" onClick={() => setOpen(true)}>
          <Icon name="flag" size={20} />
          {t("cust.report")}
        </Button>
      </div>
      {open ? (
        <Sheet open onClose={() => setOpen(false)} labelledBy="dispute-title" busy={busy}>
          <h2 className="h2" id="dispute-title">
            {t("cust.reportTitle")}
          </h2>
          <div role="radiogroup" aria-labelledby="dispute-title" className="stack-sm">
            {(Object.keys(labels) as Reason[]).map((r) => (
              <Option key={r} checked={reason === r} onSelect={() => setReason(r)}>
                <span className="grow">{labels[r]}</span>
              </Option>
            ))}
          </div>
          <TextField label={t("cust.reportComment")} value={comment} onChange={(e) => setComment(e.target.value)} maxLength={300} />
          <p className="cap" style={{ margin: 0 }}>
            {t("cust.reportNote")}
          </p>
          {error ? (
            <p className="banner bg-err rounded" role="alert">
              <Icon name="alert" size={20} />
              {error}
            </p>
          ) : null}
          <Button onClick={() => void send()} loading={busy}>
            {t("cust.reportSend")}
          </Button>
        </Sheet>
      ) : null}
    </>
  );
}
