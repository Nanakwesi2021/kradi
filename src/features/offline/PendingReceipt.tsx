"use client";

import { LinkButton } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { Icon } from "@/components/ui/Icon";
import { BigMoney, Money } from "@/components/ui/Money";
import { useSync } from "@/client/offline/SyncProvider";
import { useI18n } from "@/i18n/client";
import { formatMoney } from "@/lib/money";
import { LOCAL_ACCOUNT_PREFIX } from "@/features/sale/useMoneySubmit";
import { conflictMessage } from "./conflicts";

/**
 * M24b: saved on this phone, not yet confirmed by the server (Phase 6 §10–11,
 * §28). Says so in words, shows the operation's own reference (not a receipt
 * number), and the expected balance from the last known server balance,
 * labelled as such. Once the server confirms, it links to the real receipt.
 */
export function PendingReceipt({ operationId }: { operationId: string }) {
  const { t, locale } = useI18n();
  const { ops, loaded } = useSync();
  const op = ops.find((o) => o.operationId === operationId);
  if (!loaded) {
    return (
      <div className="center-col" aria-busy="true">
        <p className="cap">{t("common.loading")}</p>
      </div>
    );
  }
  if (op?.state === "synced") {
    const href = op.result?.transactionId ? `/m/tx/${op.result.transactionId}` : op.result?.accountId ? `/m/customers/${op.result.accountId}` : null;
    return (
      <>
        <div className="center-col" style={{ justifyContent: "flex-start", paddingTop: 96 }} role="status">
          <span className="ic-round bg-pay">
            <Icon name="cloud" size={40} />
          </span>
          <h1 className="h1">{op.kind === "createCustomer" ? t("offline.customerConfirmed") : t("offline.transactionConfirmed")}</h1>
          {op.result?.reference ? <p className="mono">{op.result.reference}</p> : null}
        </div>
        <div className="foot">
          {href ? <LinkButton href={href}>{op.kind === "createCustomer" ? t("offline.viewCustomer") : t("offline.viewReceipt")}</LinkButton> : null}
          <LinkButton href="/m" variant="ghost">
            {t("common.done")}
          </LinkButton>
        </div>
      </>
    );
  }
  if (!op) {
    return (
      <>
        <div className="center-col" style={{ justifyContent: "flex-start", paddingTop: 96 }} role="status">
          <span className="ic-round bg-pay">
            <Icon name="cloud" size={40} />
          </span>
          <h1 className="h1">{t("offline.allSent")}</h1>
        </div>
        <div className="foot">
          <LinkButton href="/m">{t("common.done")}</LinkButton>
        </div>
      </>
    );
  }
  if (op.state === "conflict" || op.state === "failed" || op.state === "cancelled") {
    return (
      <>
        <div className="center-col" style={{ justifyContent: "flex-start", paddingTop: 96 }} role="alert">
          <span className={`ic-round ${op.state === "cancelled" ? "bg-neutral" : "bg-err"}`}>
            <Icon name="alert" size={40} />
          </span>
          <h1 className="h1">{op.state === "failed" ? t("offline.statusFailedFinal") : op.state === "cancelled" ? t("offline.statusCancelled") : t("offline.statusConflict")}</h1>
          {op.state !== "cancelled" ? <p className="p">{conflictMessage(op, t)}</p> : null}
          <p className="t2">{op.kind === "createCustomer" ? t("offline.customerNotCreated") : t("offline.notPosted")}</p>
        </div>
        <div className="foot">
          <LinkButton href="/m/sync">{t("offline.syncTitle")}</LinkButton>
        </div>
      </>
    );
  }

  if (op.kind === "createCustomer") {
    const name = String(op.body.name ?? "");
    const pendingCredit = ops.find((o) => o.dependsOn === op.operationId && o.kind === "credit" && o.state !== "cancelled");
    return (
      <>
        <div className="center-col" style={{ justifyContent: "flex-start", paddingTop: 72 }} role="status" aria-live="assertive">
          <span className="ic-round bg-sync">
            <Icon name="clock" size={40} stroke={2.4} />
          </span>
          <h1 className="h1">{t("offline.customerSaved")}</h1>
          <p className="t2" style={{ margin: 0, fontSize: 17, color: "var(--ink)" }}>
            {name}
          </p>
          <Badge tone="sync" icon="clock">
            {t("offline.statusPendingSync")}
          </Badge>
          <p className="cap" style={{ margin: 0 }}>
            {t("offline.customerPendingBody", { name })}
          </p>
          <p className="cap mono" style={{ margin: 0 }}>
            {t("offline.opRef", { id: op.displayId })}
          </p>
        </div>
        <div className="foot">
          {pendingCredit ? null : (
            <LinkButton href={`/m/sale?account=${encodeURIComponent(LOCAL_ACCOUNT_PREFIX + op.operationId)}&name=${encodeURIComponent(name)}`}>{t("offline.addCreditFor", { name })}</LinkButton>
          )}
          <LinkButton href="/m" variant={pendingCredit ? undefined : "ghost"}>
            {t("common.done")}
          </LinkButton>
        </div>
      </>
    );
  }

  const amount = typeof op.body.amountMinor === "number" ? op.body.amountMinor : 0;
  const sign = op.kind === "payment" ? "-" : "+";
  const before = op.display.lastKnownBalanceMinor;
  const after = before === undefined || op.kind === "cashSale" || op.kind === "reversal" ? undefined : before + (sign === "+" ? amount : -amount);
  const tone = op.kind === "payment" ? "c-pay" : op.kind === "credit" ? "c-credit" : "";
  return (
    <>
      <div className="center-col" style={{ justifyContent: "flex-start", paddingTop: 72 }} role="status" aria-live="assertive">
        <span className="ic-round bg-sync">
          <Icon name="clock" size={40} stroke={2.4} />
        </span>
        <h1 className="h1">{t("offline.savedOffline")}</h1>
        {op.display.customerName ? (
          <p className="t2" style={{ margin: 0, fontSize: 17, color: "var(--ink)" }}>
            {op.display.customerName}
          </p>
        ) : null}
        <BigMoney minor={amount} locale={locale} sign={op.kind === "cashSale" ? undefined : sign} className={`amtbig ${tone}`} />
        {before !== undefined && after !== undefined ? (
          <div className="card" style={{ width: "100%", padding: "4px 16px", textAlign: "start" }}>
            <div className="kv">
              <span className="k">{t("offline.confirmedBalance")}</span>
              <Money minor={before} locale={locale} className="t1" />
            </div>
            <div className="kv">
              <span className="k">{t("offline.pendingChanges")}</span>
              <span className="t1">{`${sign}${formatMoney(amount, locale)}`}</span>
            </div>
            <div className="kv">
              <span style={{ fontWeight: 600 }}>{t("offline.estimatedAfterSync")}</span>
              <Money minor={after} locale={locale} className="h2" />
            </div>
          </div>
        ) : null}
        <Badge tone="sync" icon="clock">
          {op.kind === "payment" ? t("offline.paymentPendingSync") : t("offline.statusPendingSync")}
        </Badge>
        <p className="cap" style={{ margin: 0 }}>
          {t("offline.receiptNote")}
        </p>
        <p className="cap mono" style={{ margin: 0 }}>
          {t("offline.opRef", { id: op.displayId })}
        </p>
      </div>
      <div className="foot">
        <LinkButton href="/m">{t("common.done")}</LinkButton>
        <LinkButton href="/m/sync" variant="ghost">
          {t("offline.syncTitle")}
        </LinkButton>
      </div>
    </>
  );
}
