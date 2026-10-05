"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { markFlowStart } from "@/client/metrics";
import { Button } from "@/components/ui/Button";
import { Header } from "@/components/ui/Header";
import { Icon } from "@/components/ui/Icon";
import { TextField } from "@/components/ui/Fields";
import { deviceId, newOperationId } from "@/client/api";
import { useI18n } from "@/i18n/client";
import { AmountDisplay, Keypad, useKeypad } from "./Keypad";
import { ConfirmCreditSheet } from "./ConfirmCreditSheet";
import type { AccountView } from "./types";
import { useMoneySubmit } from "./useMoneySubmit";
import { useLocalAccounts } from "@/features/offline/localAccounts";

/**
 * M06: amount first, then tender (Phase 1 decision D-01).
 * With a preselected customer (from their profile) the only tender is credit.
 */
export function SaleScreen({
  account: serverAccount,
  localAccountId,
  defaultLimitMinor,
  initialMinor,
  initialNote,
  maxMinor,
  canOverride,
  notifyDefault,
  backHref,
}: {
  account: AccountView | null;
  /** `local:<operationId>`: a customer created on this phone, not yet on the server */
  localAccountId?: string;
  defaultLimitMinor?: number | null;
  initialMinor: number;
  initialNote: string;
  maxMinor: number;
  canOverride: boolean;
  notifyDefault: boolean;
  backHref: string;
}) {
  const { t } = useI18n();
  const router = useRouter();
  const kp = useKeypad(initialMinor);
  const locals = useLocalAccounts(defaultLimitMinor ?? null);
  const account = serverAccount ?? (localAccountId ? (locals.find((a) => a.id === localAccountId) ?? null) : null);
  const [note, setNote] = useState(initialNote);
  useEffect(() => markFlowStart("credit"), []);
  const [noteOpen, setNoteOpen] = useState(initialNote.length > 0);
  const [confirming, setConfirming] = useState(false);
  const [cashOpId] = useState(newOperationId);
  const cash = useMoneySubmit();

  const amount = kp.total;
  const tooLarge = amount > maxMinor;
  const invalid = amount <= 0 || tooLarge;
  const quick = t("sale.quickItems").split(",");

  const addItem = (item: string) => {
    setNoteOpen(true);
    setNote((n) => (n ? (n.split(", ").includes(item) ? n : `${n}, ${item}`) : item).slice(0, 140));
  };

  const goCredit = () => {
    if (invalid) return;
    if (account) {
      setConfirming(true);
      return;
    }
    const q = new URLSearchParams({ amount: String(amount) });
    if (note) q.set("note", note);
    router.push(`/m/sale/customer?${q}`);
  };

  return (
    <>
      <Header title={account ? t("sale.addToCustomer", { name: account.name }) : t("sale.title")} backHref={backHref} backLabel={t("common.back")} />
      <div className="amount-display">
        <AmountDisplay state={kp.state} />
        {tooLarge ? (
          <p className="field-error" role="alert">
            <Icon name="alert" size={16} />
            {t("errors.AMOUNT_TOO_LARGE")}
          </p>
        ) : null}
        {noteOpen ? (
          <div style={{ width: "100%" }}>
            <TextField label={t("sale.noteLabel")} value={note} onChange={(e) => setNote(e.target.value.slice(0, 140))} maxLength={140} />
          </div>
        ) : (
          <button type="button" className="chip" style={{ marginTop: 8 }} onClick={() => setNoteOpen(true)}>
            <Icon name="tag" size={18} />
            {t("sale.noteAdd")}
          </button>
        )}
        <div className="chips" style={{ justifyContent: "center" }}>
          {quick.map((q) => (
            <button key={q} type="button" className="chip" aria-pressed={note.split(", ").includes(q)} onClick={() => addItem(q)}>
              {q}
            </button>
          ))}
        </div>
      </div>
      {/* Enter continues only when there is a single tender (customer already chosen). */}
      <Keypad onKey={kp.press} disabled={confirming || cash.busy} onSubmit={account ? goCredit : undefined} />
      {cash.error ? (
        <p className="banner bg-err" role="alert">
          <Icon name="alert" size={20} />
          {t(`errors.${cash.error.code}`)}
        </p>
      ) : null}
      <div className="foot" style={{ paddingTop: 8 }}>
        {account ? (
          <Button variant="credit" disabled={invalid} onClick={goCredit} aria-describedby={invalid ? "amount-hint" : undefined}>
            {t("sale.addToCustomer", { name: account.name })}
          </Button>
        ) : (
          <div className="row2">
            <Button
              variant="ghost"
              disabled={invalid}
              loading={cash.busy}
              onClick={() =>
                void cash.submit({
                  kind: "cashSale",
                  path: "/api/sales",
                  body: { amountMinor: amount, operationId: cashOpId, note: note || undefined, deviceId: deviceId(), clientRecordedAt: new Date().toISOString() },
                  display: {},
                  onPosted: (d) => `/m/sales/${(d as { id: string }).id}`,
                })
              }
            >
              <Icon name="cash" />
              {t("sale.cash")}
            </Button>
            <Button variant="credit" disabled={invalid || cash.busy} onClick={goCredit} style={{ flex: 1.4 }}>
              {t("sale.onCredit")}
              <Icon name="chev" size={20} stroke={2.4} />
            </Button>
          </div>
        )}
        {invalid && amount === 0 ? (
          <p id="amount-hint" className="sr-only">
            {t("sale.enterAmount")}
          </p>
        ) : null}
      </div>
      {confirming && account ? (
        <ConfirmCreditSheet
          account={account}
          amountMinor={amount}
          note={note}
          canOverride={canOverride}
          notifyDefault={notifyDefault}
          onClose={() => setConfirming(false)}
          onChangeAmount={() => setConfirming(false)}
        />
      ) : null}
    </>
  );
}
