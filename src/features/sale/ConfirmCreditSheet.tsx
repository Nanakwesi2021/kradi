"use client";

import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { ChipGroup, Switch, TextField } from "@/components/ui/Fields";
import { Icon } from "@/components/ui/Icon";
import { LimitBar } from "@/components/ui/LimitBar";
import { BigMoney, Money } from "@/components/ui/Money";
import { Sheet } from "@/components/ui/Sheet";
import { initials } from "@/components/ui/Rows";
import { api, deviceId, newOperationId } from "@/client/api";
import { formatTime } from "@/lib/dates";
import { useSync } from "@/client/offline/SyncProvider";
import { balanceView } from "@/client/offline/model";
import { useI18n } from "@/i18n/client";
import { formatMoney } from "@/lib/money";
import { formatPhoneDisplay } from "@/lib/phone";
import type { AccountView, LedgerResultView } from "./types";
import { isLocalAccount, useMoneySubmit } from "./useMoneySubmit";

/**
 * M08 (confirm) and M10 (over limit). Before/after uses the last
 * server-confirmed balance; if this phone holds unsent operations for the
 * customer the result is labelled "Solde prévu" (spec §18).
 * The server re-checks everything: this screen only explains.
 */
export function ConfirmCreditSheet({
  account: given,
  amountMinor,
  note,
  canOverride,
  notifyDefault,
  onClose,
  onChangeAmount,
}: {
  account: AccountView;
  amountMinor: number;
  note?: string;
  canOverride: boolean;
  notifyDefault: boolean;
  onClose: () => void;
  onChangeAmount: () => void;
}) {
  const { t, locale } = useI18n();
  const { ops } = useSync();
  const [operationId] = useState(newOperationId);
  const [notify, setNotify] = useState(notifyDefault);
  const [reasonChoice, setReasonChoice] = useState<"trusted" | "exceptional" | "other" | null>(null);
  const [reasonText, setReasonText] = useState("");
  const { submit, busy, error } = useMoneySubmit();
  // Phase 4 §48: re-read the balance from the server when the sheet opens, so
  // the figures are current for this account of this shop. Offline, the last
  // known balance is used and labelled as such; the server re-checks anyway.
  const [fresh, setFresh] = useState<{ account: AccountView; at: string } | null>(null);
  const [freshFailed, setFreshFailed] = useState(false);
  const local = isLocalAccount(given.id);
  useEffect(() => {
    if (local) return; // only on this phone: nothing to read from the server yet
    let gone = false;
    void api<AccountView>(`/api/accounts/${given.id}`).then((r) => {
      if (gone) return;
      if (r.ok && r.data.id === given.id) setFresh({ account: r.data, at: new Date().toISOString() });
      else setFreshFailed(true);
    });
    return () => {
      gone = true;
    };
  }, [given.id, local]);
  const account = fresh?.account ?? given;
  const inactive = account.label === "suspended";

  // Phase 6 §29: the server's balance plus what this phone still holds for
  // the account; the result is labelled "expected", never a balance.
  const view = balanceView(account.balanceMinor, ops, account.id);
  const before = view.estimatedMinor;
  const after = before + amountMinor;
  const expected = view.pendingCount > 0 || local;
  const overLimit = account.creditLimitMinor !== null && after > account.creditLimitMinor;
  const serverSaysOver = error?.code === "CREDIT_LIMIT_EXCEEDED";
  const showOverLimit = overLimit || serverSaysOver;

  const overrideReason =
    reasonChoice === "trusted"
      ? t("confirm.reasonTrusted")
      : reasonChoice === "exceptional"
        ? t("confirm.reasonExceptional")
        : reasonChoice === "other" && reasonText.trim().length >= 3
          ? reasonText.trim()
          : null;
  const availableAfter = account.creditLimitMinor === null ? null : Math.max(0, account.creditLimitMinor - after);

  const send = (overrideLimit: boolean) =>
    submit({
      kind: "credit",
      path: `/api/accounts/${account.id}/credit`,
      accountId: account.id,
      body: {
        amountMinor,
        note: note || undefined,
        operationId,
        notify,
        overrideLimit,
        ...(overrideLimit && overrideReason ? { overrideReason } : {}),
        deviceId: deviceId(),
        clientRecordedAt: new Date().toISOString(),
      },
      display: { customerName: account.name, lastKnownBalanceMinor: account.balanceMinor },
      onPosted: (d) => `/m/tx/${(d as LedgerResultView).transaction.id}`,
    });

  const amountText = formatMoney(amountMinor, locale);
  const titleId = "confirm-credit-title";

  return (
    <Sheet open onClose={onClose} labelledBy={titleId} role={showOverLimit ? "alertdialog" : "dialog"} busy={busy}>
      {showOverLimit ? (
        <div style={{ display: "flex", gap: 12, alignItems: "flex-start" }}>
          <span className="ic-c bg-warn">
            <Icon name="alert" />
          </span>
          <div>
            <h2 className="h2" id={titleId}>
              {t("confirm.overLimitTitle", { name: account.name })}
            </h2>
            <p className="t2" style={{ margin: "4px 0 0" }}>
              {t("confirm.overLimitBody", {
                limit: formatMoney(account.creditLimitMinor ?? 0, locale),
                after: formatMoney(after, locale),
              })}
            </p>
          </div>
        </div>
      ) : (
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <span className="av lg" aria-hidden="true">
            {initials(account.name)}
          </span>
          <div className="grow">
            <h2 className="h2" id={titleId}>
              {account.name}
            </h2>
            <bdi dir="ltr" className="cap num">
              {formatPhoneDisplay(account.phone)}
            </bdi>
          </div>
          <Badge tone="credit" icon="up">
            {t("confirm.creditBadge")}
          </Badge>
        </div>
      )}

      {!showOverLimit ? (
        <div style={{ textAlign: "center", padding: "4px 0" }}>
          <BigMoney minor={amountMinor} locale={locale} sign="+" className="amtbig c-credit" />
          {note ? (
            <p className="cap" style={{ margin: "4px 0 0" }}>
              {note}
            </p>
          ) : null}
        </div>
      ) : null}

      <div>
        <div className="kv">
          <span className="k">{t("confirm.currentBalance")}</span>
          <Money minor={before} locale={locale} className="t1" />
        </div>
        <div className="kv">
          <span className="k">{t("confirm.thisCredit")}</span>
          <Money minor={amountMinor} locale={locale} sign="+" className="t1 c-credit" />
        </div>
        <div className="kv">
          <span style={{ fontWeight: 600 }}>{expected ? t("confirm.expectedBalance") : t("confirm.newBalance")}</span>
          <Money minor={after} locale={locale} className="h2" />
        </div>
        {availableAfter !== null ? (
          <div className="kv">
            <span className="k">{t("confirm.availableAfter")}</span>
            <Money minor={availableAfter} locale={locale} className="t1" />
          </div>
        ) : null}
      </div>
      <LimitBar balanceMinor={after} limitMinor={account.creditLimitMinor} locale={locale} />
      <p className="cap" style={{ margin: 0 }} aria-live="polite">
        {local ? t("offline.statusLocalOnly") : fresh ? t("confirm.checkedAt", { time: formatTime(fresh.at) }) : freshFailed ? t("confirm.lastKnown") : t("confirm.checking")}
      </p>
      {inactive ? (
        <p className="banner bg-neutral rounded" role="alert">
          <Icon name="pause" size={20} />
          {t("customer.restrictedBanner", { name: account.name })}
        </p>
      ) : null}

      {!showOverLimit ? (
        <Switch checked={notify} onChange={setNotify} label={t("confirm.sms", { name: account.name })} />
      ) : null}

      {error && !serverSaysOver ? (
        <p className="banner bg-err rounded" role="alert">
          <Icon name="alert" size={20} />
          {t(`errors.${error.code}`)}
        </p>
      ) : null}

      {showOverLimit ? (
        canOverride ? (
          <>
            <ChipGroup
              label={t("confirm.overrideReason")}
              value={reasonChoice}
              onChange={setReasonChoice}
              options={[
                { value: "trusted", label: t("confirm.reasonTrusted") },
                { value: "exceptional", label: t("confirm.reasonExceptional") },
                { value: "other", label: t("confirm.reasonOther") },
              ]}
            />
            {reasonChoice === "other" ? (
              <TextField label={t("confirm.reasonOtherLabel")} value={reasonText} onChange={(e) => setReasonText(e.target.value)} maxLength={200} />
            ) : null}
            <Button variant="credit" loading={busy} disabled={!overrideReason} onClick={() => void send(true)}>
              {t("confirm.overLimitOwner", { amount: amountText })}
            </Button>
            <div className="row2">
              <Button variant="ghost" size="sm" onClick={onChangeAmount} disabled={busy}>
                {t("confirm.changeAmount")}
              </Button>
              <Button variant="ghost" size="sm" onClick={onClose} disabled={busy}>
                {t("common.cancel")}
              </Button>
            </div>
          </>
        ) : (
          <>
            <p className="banner bg-warn rounded">
              <Icon name="lock" size={20} />
              {t("confirm.overLimitStaff")}
            </p>
            <Button variant="ghost" onClick={onChangeAmount}>
              {t("confirm.changeAmount")}
            </Button>
          </>
        )
      ) : (
        <>
          <Button variant="credit" loading={busy} loadingLabel={t("common.sending")} disabled={inactive} onClick={() => void send(false)}>
            {t("confirm.confirmCredit", { amount: amountText })}
          </Button>
          <Button variant="text" onClick={onChangeAmount} disabled={busy}>
            {t("confirm.editAmount")}
          </Button>
        </>
      )}
    </Sheet>
  );
}
