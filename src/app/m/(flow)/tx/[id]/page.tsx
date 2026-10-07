import Link from "next/link";
import { notFound } from "next/navigation";
import { LinkButton } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { Header } from "@/components/ui/Header";
import { Icon } from "@/components/ui/Icon";
import { BigMoney, Money } from "@/components/ui/Money";
import { getDb } from "@/server/db/client";
import { can } from "@/server/auth/permissions";
import { getAccount } from "@/server/domain/customers";
import { getReceipt } from "@/server/domain/ledger";
import { messageStateForTransaction, type MessageState } from "@/server/domain/notifications";
import { receiptText } from "@/server/domain/receipts";
import { getLocale, getT, orNotFound, requireMerchant, pageTitle } from "@/server/page";
import { ReceiptShare } from "@/features/receipts/ReceiptShare";
import { formatWhen } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { uuid } from "@/lib/validation";
import type { TKey } from "@/i18n/translate";

export const generateMetadata = pageTitle("titles.receipt");

const REASON_KEY: Record<string, TKey> = {
  wrong_amount: "success.reasonWrongAmount",
  wrong_customer: "success.reasonWrongCustomer",
  duplicate: "success.reasonDuplicate",
  other: "success.reasonOther",
  provider_refund: "success.reasonProviderRefund",
  sale_return: "success.reasonSaleReturn",
};

const MESSAGE: Record<MessageState, { key: TKey; tone: "pay" | "sync" | "err" | "neutral" }> = {
  queued: { key: "receipt.messageQueued", tone: "sync" },
  sent: { key: "receipt.messageSent", tone: "neutral" },
  delivered: { key: "receipt.messageDelivered", tone: "pay" },
  failed: { key: "receipt.messageFailed", tone: "err" },
  opted_out: { key: "receipt.messageOptedOut", tone: "neutral" },
  no_provider: { key: "receipt.messageNoProvider", tone: "neutral" },
  none: { key: "receipt.messageNone", tone: "neutral" },
};

/**
 * M09 / M16 success receipt, and (with ?view=detail, from any history) the
 * transaction detail. Rebuilt from the ledger on every load, so a refresh
 * shows the same authoritative result. Only actions the current role may
 * perform are rendered; the server enforces them again.
 */
export default async function Receipt({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ view?: string }> }) {
  const ctx = await requireMerchant();
  const id = uuid.safeParse((await params).id);
  if (!id.success) notFound();
  const detail = (await searchParams).view === "detail";
  const [t, locale, db] = [await getT(), await getLocale(), await getDb()];
  const r = await orNotFound(getReceipt(db, ctx, id.data));
  const tx = r.transaction;
  const tz = ctx.shop.timezone;
  const [account, message] = await Promise.all([getAccount(db, ctx, tx.accountId), messageStateForTransaction(db, ctx.shop.id, tx.id)]);
  const text = receiptText(r, locale, tz);
  const kind = tx.type === "payment" ? "pay" : tx.type === "credit" ? "credit" : "neutral";
  const amount = formatMoney(tx.amountMinor, locale);
  const title = tx.type === "credit" ? t("success.creditTitle") : tx.type === "payment" ? t("success.paymentTitle") : t("success.reversalTitle");
  const body =
    tx.type === "credit"
      ? t("success.creditBody", { amount, name: r.customerName })
      : tx.type === "payment"
        ? t("success.paymentBody", { amount, name: r.customerName })
        : t("success.reversalBody", { reference: tx.reversesReference ?? "", name: r.customerName });
  const afterLabel = tx.type === "payment" ? t("success.remaining") : t("success.newBalance");
  const reasonCode = tx.reason?.split(":")[0] ?? "";
  const reasonText = tx.reason?.includes(":") ? tx.reason.slice(tx.reason.indexOf(":") + 1).trim() : null;
  const canReverse = can(ctx.role, "tx.reverse") && tx.status !== "reversed" && (tx.type === "credit" || tx.type === "payment");
  const m = MESSAGE[message];

  const statusBadge = r.settled ? (
    <Badge tone="pay" icon="check">
      {t("success.settled")}
    </Badge>
  ) : tx.status === "reversed" ? (
    <Badge tone="neutral" icon="undo">
      {t("status.reversed")}
    </Badge>
  ) : (
    <Badge tone="pay" icon="check">
      {t("status.posted")}
    </Badge>
  );

  const facts = (
    <div className="card" style={{ width: "100%", padding: "4px 16px", textAlign: "start" }}>
      {detail ? (
        <>
          <div className="kv">
            <span className="k">{t("receipt.customer")}</span>
            <Link href={`/m/customers/${tx.accountId}`}>{r.customerName}</Link>
          </div>
          <div className="kv">
            <span className="k">{t("receipt.type")}</span>
            <span>{t(`tx.${tx.type}`)}</span>
          </div>
          <div className="kv">
            <span className="k">{t("receipt.amount")}</span>
            <Money minor={tx.amountMinor} locale={locale} sign={tx.effectMinor >= 0 ? "+" : "-"} className={`t1 ${kind === "neutral" ? "" : `c-${kind}`}`} />
          </div>
          <div className="kv">
            <span className="k">{t("receipt.currency")}</span>
            <span className="mono">{tx.currency}</span>
          </div>
          <div className="kv">
            <span className="k">{t("receipt.status")}</span>
            {statusBadge}
          </div>
          <div className="kv">
            <span className="k">{t("receipt.date")}</span>
            <span>{formatWhen(tx.postedAt, locale, new Date(), tz)}</span>
          </div>
          {tx.actorName ? (
            <div className="kv">
              <span className="k">{t("receipt.recordedBy")}</span>
              <span>{tx.actorName}</span>
            </div>
          ) : null}
          {tx.paymentMethod ? (
            <div className="kv">
              <span className="k">{t("receipt.method")}</span>
              <span>{t(`tx.${tx.paymentMethod as "cash"}`)}</span>
            </div>
          ) : null}
          {tx.note ? (
            <div className="kv">
              <span className="k">{t("receipt.note")}</span>
              <span>{tx.note}</span>
            </div>
          ) : null}
          {tx.source === "offline_sync" && tx.clientRecordedAt ? (
            <div className="kv">
              <span className="k">{t("receipt.source")}</span>
              <span>{t("receipt.recordedOffline", { when: formatWhen(tx.clientRecordedAt, locale, new Date(), tz) })}</span>
            </div>
          ) : null}
          {tx.reversedById && tx.reversedByReference ? (
            <div className="kv">
              <span className="k">{t("status.reversed")}</span>
              <Link href={`/m/tx/${tx.reversedById}?view=detail`} className="mono">
                {t("receipt.reversedBy", { reference: tx.reversedByReference })}
              </Link>
            </div>
          ) : null}
        </>
      ) : null}
      {r.original ? (
        <>
          <div className="kv">
            <span className="k">{t("success.originalLine")}</span>
            <Link href={`/m/tx/${r.original.id}?view=detail`}>
              {t(`tx.${r.original.type}`)} <Money minor={r.original.amountMinor} locale={locale} /> · <span className="mono">{r.original.reference}</span>
            </Link>
          </div>
          <div className="kv">
            <span className="k">{t("success.reason")}</span>
            <span>
              {REASON_KEY[reasonCode] ? t(REASON_KEY[reasonCode]!) : reasonCode}
              {reasonText ? ` · ${reasonText}` : ""}
            </span>
          </div>
        </>
      ) : null}
      <div className="kv">
        <span className="k">{t("success.previousBalance")}</span>
        <Money minor={r.previousBalanceMinor} locale={locale} className="t1" />
      </div>
      {r.replacement ? (
        <div className="kv">
          <span className="k">
            {t("success.replacementLine")} · <span className="mono">{r.replacement.reference}</span>
          </span>
          <Money minor={r.replacement.amountMinor} locale={locale} sign={r.replacement.effectMinor >= 0 ? "+" : "-"} className="t1" />
        </div>
      ) : null}
      <div className="kv">
        <span style={{ fontWeight: 600 }}>{afterLabel}</span>
        <Money minor={r.newBalanceMinor} locale={locale} className="h2" />
      </div>
      <div className="kv">
        <span className="k">{t("common.reference")}</span>
        <span className="mono" style={{ fontSize: 15, fontWeight: 600 }}>
          {tx.reference}
        </span>
      </div>
      <div className="kv">
        <span className="k">{t("receipt.message")}</span>
        <Badge tone={m.tone} icon="msg">
          {t(m.key)}
        </Badge>
      </div>
    </div>
  );

  if (detail) {
    return (
      <>
        <Header title={t("receipt.detailTitle")} backHref={`/m/customers/${tx.accountId}/history`} backLabel={t("common.back")} />
        <div className="scroll" style={{ gap: 16 }}>
          {facts}
          <ReceiptShare transactionId={tx.id} text={text} phone={account.phone} />
          {canReverse ? (
            <LinkButton href={`/m/customers/${tx.accountId}/history?correct=${tx.id}`} variant="ghost">
              <Icon name="undo" size={20} />
              {t("success.correct")}
            </LinkButton>
          ) : null}
        </div>
      </>
    );
  }

  return (
    <>
      <div className="scroll" style={{ alignItems: "center", textAlign: "center", gap: 16, paddingTop: 40 }}>
        <div role="status" aria-live="assertive" className="center-col" style={{ padding: 0, gap: 12 }}>
          <span className={`ic-round bg-${kind}`}>
            <Icon name={tx.type === "reversal" ? "undo" : "check"} size={40} stroke={2.6} />
          </span>
          <h1 className="h1">{title}</h1>
          <p className="t2" style={{ margin: 0, fontSize: 17, color: "var(--ink)" }}>
            {body}
          </p>
        </div>
        <BigMoney minor={tx.amountMinor} locale={locale} sign={tx.effectMinor >= 0 ? "+" : "-"} className={`amtbig ${kind === "neutral" ? "" : `c-${kind}`}`} />
        {facts}
        <div className="chips" style={{ justifyContent: "center", alignItems: "center" }}>
          {statusBadge}
          <span className="cap">
            {formatWhen(tx.postedAt, locale, new Date(), tz)}
            {tx.actorName ? ` · ${tx.actorName}` : ""}
          </span>
        </div>
        <ReceiptShare transactionId={tx.id} text={text} phone={account.phone} />
      </div>
      <div className="foot">
        <LinkButton href="/m">{t("common.done")}</LinkButton>
        <LinkButton href={`/m/customers/${tx.accountId}`} variant="ghost">
          {t("success.viewAccount", { name: r.customerName })}
        </LinkButton>
        {canReverse ? (
          <LinkButton href={`/m/customers/${tx.accountId}/history?correct=${tx.id}`} variant="text" style={{ minHeight: 44, fontSize: 15 }}>
            {t("success.correct")}
          </LinkButton>
        ) : null}
      </div>
    </>
  );
}
