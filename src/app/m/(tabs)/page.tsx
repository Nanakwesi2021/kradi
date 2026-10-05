import Link from "next/link";
import { Icon } from "@/components/ui/Icon";
import { BigMoney, Money } from "@/components/ui/Money";
import { LinkButton } from "@/components/ui/Button";
import { AccountBadge, CustomerRow, TxRow } from "@/components/ui/Rows";
import { EmptyState } from "@/components/ui/States";
import { SyncIndicator } from "@/features/shell/MerchantChrome";
import { getDb } from "@/server/db/client";
import { getMerchantDashboard } from "@/server/domain/dashboard";
import { getLocale, getT, requireMerchant, pageTitle } from "@/server/page";
import { formatDay } from "@/lib/dates";
import { InsightsPanel } from "@/features/intelligence/InsightsPanel";
import { dailySummary, merchantInsights } from "@/server/intelligence/insights";
import { isEnabled } from "@/server/admin/flags";
import { ShopSwitcher } from "@/features/org/ShopSwitcher";
import { myShops } from "@/server/org/shops";

export const generateMetadata = pageTitle("titles.home");

/** M05: what do I need to know right now? All figures come from the ledger. */
export default async function Home() {
  const ctx = await requireMerchant();
  const [t, locale, db] = [await getT(), await getLocale(), await getDb()];
  const d = await getMerchantDashboard(db, ctx);
  // Phase 12: insights are an enhancement; if they fail, the home page still renders.
  const [insights, assistant] = await Promise.all([merchantInsights(db, ctx).catch(() => null), isEnabled(db, "merchant_assistant", ctx.shop.id).catch(() => false)]);
  const summary = insights ? await dailySummary(db, ctx).catch(() => null) : null;
  // Phase 13: the switcher appears only for people working in several shops.
  const shops = await myShops(db, ctx);
  const isEmpty = d.showTotals && d.customerCount === 0;

  return (
    <>
      <header className="top pad-start">
        <div className="grow">
          <div className="cap">{t("home.hello", { name: ctx.staffName })}</div>
          <h1 className="title" style={{ padding: 0 }}>
            {shops.length > 1 ? <ShopSwitcher shops={shops.map((s) => ({ shopId: s.shopId, name: s.name, role: s.role }))} currentId={ctx.shop.id} /> : ctx.shop.name}
          </h1>
        </div>
        <SyncIndicator />
        {assistant ? (
          <Link className="ib" href="/m/assistant" aria-label={t("assistant.title")}>
            <Icon name="help" size={24} />
          </Link>
        ) : null}
        <Link className="ib" href="/m/notifications" aria-label={t("home.notifications")}>
          <Icon name="bell" size={24} />
        </Link>
      </header>

      {isEmpty ? (
        <EmptyState
          icon="book"
          title={t("empty.carnetTitle")}
          body={t("empty.carnetBody")}
          action={
            <LinkButton href="/m/customers/new">
              <Icon name="userplus" />
              {t("empty.addCustomer")}
            </LinkButton>
          }
        />
      ) : (
        <div className="scroll" style={{ gap: 14 }}>
          {d.showTotals && d.outstandingMinor !== null ? (
            <Link href="/m/carnet" className="card pad stack-sm" style={{ textDecoration: "none", color: "inherit", gap: 6 }}>
              <div className="between">
                <span className="t2" style={{ fontWeight: 600, color: "var(--ink)" }}>
                  {t("home.owedToYou")}
                </span>
                <span className="cap" style={{ display: "flex", alignItems: "center", gap: 2 }}>
                  {d.customersOwing === 1 ? t("home.customersOwingOne") : t("home.customersOwing", { n: d.customersOwing ?? 0 })}
                  <Icon name="chev" size={16} />
                </span>
              </div>
              <BigMoney minor={d.outstandingMinor} locale={locale} />
            </Link>
          ) : null}

          <div className="card" style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))" }}>
            {[
              { label: t("home.salesToday"), minor: d.today.salesMinor, cls: "" },
              { label: t("home.creditToday"), minor: d.today.creditMinor, cls: "c-credit", sign: "+" as const },
              { label: t("home.collectedToday"), minor: d.today.collectedMinor, cls: "c-pay" },
            ].map((c, i) => (
              <div key={c.label} style={{ padding: "12px 14px", borderInlineEnd: i < 2 ? "1px solid var(--line)" : undefined, minWidth: 0 }}>
                <div className="cap">{c.label}</div>
                <Money minor={c.minor} locale={locale} currency={false} sign={c.minor > 0 ? c.sign : undefined} className={`t1 ${c.cls}`} />
              </div>
            ))}
          </div>

          {!insights && (d.pending.disputes || d.pending.failedMessages) ? (
            <Link href="/m/notifications" className="banner bg-warn rounded" style={{ textDecoration: "none" }}>
              <Icon name="flag" size={20} />
              <span className="grow">
                {[
                  d.pending.disputes ? (d.pending.disputes === 1 ? t("home.disputesOne") : t("home.disputes", { n: d.pending.disputes })) : null,
                  d.pending.failedMessages
                    ? d.pending.failedMessages === 1
                      ? t("home.failedMessagesOne")
                      : t("home.failedMessages", { n: d.pending.failedMessages })
                    : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
              <Icon name="chev" size={18} />
            </Link>
          ) : null}

          <div className="row2">
            <LinkButton href="/m/sale" variant="credit">
              <Icon name="up" stroke={2.4} />
              {t("home.credit")}
            </LinkButton>
            <LinkButton href="/m/sale/customer?mode=payment" variant="pay">
              <Icon name="down" stroke={2.4} />
              {t("home.payment")}
            </LinkButton>
          </div>

          {insights ? <InsightsPanel summary={summary} insights={insights.items} /> : null}

          <div className="between">
            <h2 className="sec">{t("home.attention")}</h2>
            <Link className="cap" href="/m/carnet?filter=overdue">
              {t("common.seeAll")}
            </Link>
          </div>
          {d.attention.length ? (
            <div className="list">
              {d.attention.map((a) => (
                <CustomerRow
                  key={a.id}
                  href={`/m/customers/${a.id}`}
                  name={a.name}
                  sub={a.lastPaymentAt ? t("customer.lastPaymentShort", { when: formatDay(a.lastPaymentAt, locale) }) : t("customer.neverPaid")}
                  balanceMinor={a.balanceMinor}
                  right={<AccountBadge label={a.label} locale={locale} />}
                  locale={locale}
                />
              ))}
            </div>
          ) : (
            <p className="card pad t2" style={{ margin: 0 }}>
              {t("home.noAttention")}
            </p>
          )}

          <h2 className="sec">{t("home.recent")}</h2>
          {d.recent.length ? (
            <div className="list">
              {d.recent.map((tx) => (
                <TxRow
                  key={tx.id}
                  tx={{ ...tx, balanceAfterMinor: undefined }}
                  title={tx.accountName}
                  href={`/m/tx/${tx.id}?view=detail`}
                  locale={locale}
                  showDay
                />
              ))}
            </div>
          ) : (
            <p className="card pad t2" style={{ margin: 0 }}>
              {t("home.noRecent")}
            </p>
          )}
        </div>
      )}
    </>
  );
}
