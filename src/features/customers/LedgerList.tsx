"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, newOperationId } from "@/client/api";
import { Button } from "@/components/ui/Button";
import { Option, TextField } from "@/components/ui/Fields";
import { Icon } from "@/components/ui/Icon";
import { Money } from "@/components/ui/Money";
import { TxRow, type TxRowData } from "@/components/ui/Rows";
import { Sheet } from "@/components/ui/Sheet";
import { useToast } from "@/components/ui/Toast";
import { useI18n } from "@/i18n/client";
import { dayKey, formatDay, formatWhen } from "@/lib/dates";
import { parseAmountToMinor } from "@/lib/money";

export interface LedgerItem extends TxRowData {
  reference: string;
  balanceAfterMinor: number;
}

interface Page {
  items: LedgerItem[];
  next: { beforeSeq: number } | null;
}

type Reason = "wrong_amount" | "wrong_customer" | "duplicate" | "other";

/**
 * M17 + M18. Day-grouped ledger with keyset "load more". Each line opens
 * its detail; ?correct=<id> (linked from the detail for owner/manager)
 * opens the correction sheet (reversal + optional replacement); staff who
 * reach it see the "owner only" sheet (S03).
 */
export function LedgerList({
  accountId,
  initial,
  filter,
  canReverse,
  currentBalanceMinor,
  correctionTarget,
}: {
  accountId: string;
  initial: Page;
  filter: string;
  canReverse: boolean;
  currentBalanceMinor: number;
  correctionTarget: LedgerItem | null;
}) {
  const { t, locale } = useI18n();
  const router = useRouter();
  const toast = useToast();
  const [items, setItems] = useState(initial.items);
  const [next, setNext] = useState(initial.next);
  const [loading, setLoading] = useState(false);
  const [target, setTarget] = useState<LedgerItem | null>(correctionTarget);
  const [reason, setReason] = useState<Reason>("wrong_amount");
  const [amountText, setAmountText] = useState("");
  const [comment, setComment] = useState("");
  const [operationId] = useState(newOperationId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadMore = async () => {
    if (!next) return;
    setLoading(true);
    const q = new URLSearchParams({ filter, beforeSeq: String(next.beforeSeq) });
    const r = await api<Page>(`/api/accounts/${accountId}/ledger?${q}`);
    setLoading(false);
    if (!r.ok) {
      toast(t(`errors.${r.code}`), "error");
      return;
    }
    setItems((xs) => [...xs, ...r.data.items]);
    setNext(r.data.next);
  };

  const replacementMinor = reason === "wrong_amount" ? parseAmountToMinor(amountText) : null;
  const effectOf = (it: LedgerItem) => it.effectMinor;
  const preview =
    target && (reason !== "wrong_amount" || (replacementMinor !== null && replacementMinor > 0))
      ? currentBalanceMinor - effectOf(target) + (replacementMinor ? (target.type === "credit" ? replacementMinor : -replacementMinor) : 0)
      : null;

  const correct = async () => {
    if (!target) return;
    if (reason === "wrong_amount" && !(replacementMinor && replacementMinor > 0)) {
      setError(t("validation.amount"));
      return;
    }
    if (reason === "other" && comment.trim().length < 2) {
      setError(t("validation.name"));
      return;
    }
    setBusy(true);
    setError(null);
    const r = await api<{ transaction: { id: string } }>(`/api/transactions/${target.id}/reversal`, {
      body: {
        reason,
        operationId,
        ...(reason === "wrong_amount" && replacementMinor ? { replacementAmountMinor: replacementMinor } : {}),
        ...(comment.trim() ? { comment: comment.trim() } : {}),
      },
    });
    setBusy(false);
    if (!r.ok) {
      setError(r.network ? t("errors.NETWORK") : t(`errors.${r.code}`));
      return;
    }
    router.replace(`/m/tx/${r.data.transaction.id}`);
    router.refresh();
  };

  if (items.length === 0) {
    return (
      <p className="card pad t2" style={{ margin: 16 }}>
        {t("empty.noHistory")}
      </p>
    );
  }

  const groups: { key: string; label: string; rows: LedgerItem[] }[] = [];
  for (const it of items) {
    const key = dayKey(it.occurredAt);
    const g = groups[groups.length - 1];
    if (g && g.key === key) g.rows.push(it);
    else groups.push({ key, label: formatDay(it.occurredAt, locale), rows: [it] });
  }

  return (
    <>
      <div style={{ background: "var(--surface)", borderTop: "1px solid var(--line)" }}>
        {groups.map((g) => (
          <section key={g.key} aria-label={g.label}>
            <h2 className="day">{g.label}</h2>
            {g.rows.map((it) => (
              // Every line opens its detail (reference, author, message, receipt);
              // the correction is offered there to roles allowed to correct.
              <TxRow key={it.id} tx={it} locale={locale} href={`/m/tx/${it.id}?view=detail`} />
            ))}
          </section>
        ))}
      </div>
      {next ? (
        <div style={{ padding: 16 }}>
          <Button variant="ghost" size="sm" loading={loading} onClick={() => void loadMore()}>
            {t("carnet.loadMore")}
          </Button>
        </div>
      ) : null}

      {target && !canReverse ? (
        <Sheet open onClose={() => setTarget(null)} labelledBy="ro-title" role="alertdialog">
          <span className="ic-c bg-neutral">
            <Icon name="lock" />
          </span>
          <h2 className="h2" id="ro-title">
            {t("correction.ownerOnlyTitle")}
          </h2>
          <p className="t2" style={{ margin: 0 }}>
            {t("correction.ownerOnlyBody")}
          </p>
          <Button variant="ghost" onClick={() => setTarget(null)}>
            {t("common.close")}
          </Button>
        </Sheet>
      ) : null}

      {target && canReverse ? (
        <Sheet open onClose={() => setTarget(null)} labelledBy="corr-title" busy={busy}>
          <div>
            <h2 className="h2" id="corr-title">
              {t("correction.title")}
            </h2>
            <p className="t2" style={{ margin: "4px 0 0" }}>
              {t(`tx.${target.type}`)} <Money minor={target.amountMinor} locale={locale} /> · {formatWhen(target.occurredAt, locale)}
              {target.actorName ? ` · ${target.actorName}` : ""}
            </p>
          </div>
          <div role="radiogroup" aria-label={t("correction.what")} className="stack-sm">
            <p className="sec">{t("correction.what")}</p>
            {(["wrong_amount", "wrong_customer", "duplicate", "other"] as Reason[]).map((r) => (
              <Option key={r} checked={reason === r} onSelect={() => setReason(r)}>
                <span className="grow">
                  {t(r === "wrong_amount" ? "correction.wrongAmount" : r === "wrong_customer" ? "correction.wrongCustomer" : r === "duplicate" ? "correction.duplicate" : "correction.other")}
                </span>
              </Option>
            ))}
          </div>
          {reason === "wrong_amount" ? (
            <TextField label={t("correction.rightAmount")} inputMode="decimal" value={amountText} onChange={(e) => setAmountText(e.target.value)} className="num" autoFocus />
          ) : null}
          {reason === "other" ? <TextField label={t("correction.otherReason")} value={comment} onChange={(e) => setComment(e.target.value)} maxLength={200} /> : null}
          {reason === "wrong_customer" ? (
            <p className="cap" style={{ margin: 0 }}>
              {t("correction.wrongCustomerHelp")}
            </p>
          ) : null}
          {preview !== null ? (
            <div className="card" style={{ padding: "4px 14px", background: "var(--bg)" }}>
              <div className="kv">
                <span className="k">{t("correction.reversal")}</span>
                <Money minor={-target.effectMinor} locale={locale} signed className="t1" />
              </div>
              {replacementMinor ? (
                <div className="kv">
                  <span className="k">{t("correction.replacement")}</span>
                  <Money minor={target.type === "credit" ? replacementMinor : -replacementMinor} locale={locale} signed className={`t1 ${target.type === "credit" ? "c-credit" : "c-pay"}`} />
                </div>
              ) : null}
              <div className="kv">
                <span style={{ fontWeight: 600 }}>{t("correction.resultBalance")}</span>
                <Money minor={preview} locale={locale} className="t1" />
              </div>
            </div>
          ) : null}
          <p className="cap" style={{ margin: 0, display: "flex", gap: 6, alignItems: "center" }}>
            <Icon name="shield" size={14} />
            {t("correction.note")}
          </p>
          {error ? (
            <p className="banner bg-err rounded" role="alert">
              <Icon name="alert" size={20} />
              {error}
            </p>
          ) : null}
          <Button onClick={() => void correct()} loading={busy}>
            {t("correction.submit")}
          </Button>
        </Sheet>
      ) : null}
    </>
  );
}
