import Link from "next/link";
import { Header } from "@/components/ui/Header";
import { Icon } from "@/components/ui/Icon";
import { EmptyState } from "@/components/ui/States";
import { Money } from "@/components/ui/Money";
import { getDb } from "@/server/db/client";
import { listShopNotifications } from "@/server/domain/notifications";
import { listShopOpenDisputes } from "@/server/domain/portal";
import { getLocale, getT, requireMerchant, pageTitle } from "@/server/page";
import { formatWhen } from "@/lib/dates";

export const generateMetadata = pageTitle("titles.notifications");

/**
 * S06. Real events only: open customer disputes and the true state of each
 * customer message (queued, sent, delivered only on a provider receipt,
 * failed, or skipped with the reason).
 */
export default async function Notifications() {
  const ctx = await requireMerchant();
  const [t, locale, db] = [await getT(), await getLocale(), await getDb()];
  const [disputes, messages] = await Promise.all([listShopOpenDisputes(db, ctx.shop.id), listShopNotifications(db, ctx.shop.id, 30)]);
  const nameOf = (p: unknown) => {
    const v = (p as { accountName?: unknown })?.accountName;
    return typeof v === "string" ? v : "";
  };
  return (
    <>
      <Header title={t("notifications.title")} backHref="/m" backLabel={t("common.back")} />
      {disputes.length === 0 && messages.length === 0 ? (
        <EmptyState icon="bell" title={t("empty.noNotifications")} />
      ) : (
        <div className="scroll">
          {disputes.length ? (
            <div className="list">
              {disputes.map((d) => (
                <Link key={d.id} className="row" href={`/m/customers/${d.accountId}/history?correct=${d.transactionId}`} style={{ alignItems: "flex-start" }}>
                  <span className="ic-c bg-warn">
                    <Icon name="flag" size={20} />
                  </span>
                  <div className="grow">
                    <div className="t1">
                      {d.accountName} · {t("cust.disputed")}
                    </div>
                    <div className="t2">
                      <Money minor={d.amountMinor} locale={locale} />
                      {d.comment ? ` · « ${d.comment} »` : ""}
                    </div>
                    <div className="cap">{formatWhen(d.createdAt, locale)}</div>
                  </div>
                </Link>
              ))}
            </div>
          ) : null}
          {messages.length ? (
            <div className="list">
              {messages.map((m) => {
                const name = nameOf(m.payload) || t(`notifications.template_${m.template as "credit"}`);
                const key =
                  m.status === "delivered"
                    ? "notifications.smsDelivered"
                    : m.status === "sent"
                      ? "notifications.smsSent"
                      : m.status === "failed"
                        ? "notifications.smsFailed"
                        : m.status === "skipped"
                          ? "notifications.smsSkipped"
                          : "notifications.smsQueued";
                const why = m.status === "skipped" ? t(m.lastError === "opted_out" ? "receipt.messageOptedOut" : "receipt.messageNoProvider") : null;
                const inner = (
                  <>
                    <span className={`ic-c ${m.status === "failed" ? "bg-err" : m.status === "delivered" ? "bg-pay" : m.status === "queued" ? "bg-sync" : "bg-neutral"}`}>
                      <Icon name="msg" size={20} />
                    </span>
                    <div className="grow">
                      <div className="t1">
                        {t(key, { name })} · {t(`notifications.template_${m.template as "credit"}`)}
                      </div>
                      <div className="cap">
                        {formatWhen(m.createdAt, locale, new Date(), ctx.shop.timezone)}
                        {why ? ` · ${why}` : ""}
                      </div>
                    </div>
                  </>
                );
                return m.transactionId ? (
                  <Link key={m.id} className="row" href={`/m/tx/${m.transactionId}?view=detail`}>
                    {inner}
                  </Link>
                ) : m.accountId ? (
                  <Link key={m.id} className="row" href={`/m/customers/${m.accountId}`}>
                    {inner}
                  </Link>
                ) : (
                  <div key={m.id} className="row static">
                    {inner}
                  </div>
                );
              })}
            </div>
          ) : null}
        </div>
      )}
    </>
  );
}
