import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge } from "@/components/ui/Badge";
import { LinkButton } from "@/components/ui/Button";
import { Header } from "@/components/ui/Header";
import { Icon } from "@/components/ui/Icon";
import { LimitBar } from "@/components/ui/LimitBar";
import { PendingBalance } from "@/features/offline/PendingBalance";
import { BigMoney } from "@/components/ui/Money";
import { AccountBadge, TxRow, initials } from "@/components/ui/Rows";
import { getDb } from "@/server/db/client";
import { can } from "@/server/auth/permissions";
import { getAccount } from "@/server/domain/customers";
import { listAccountLedger } from "@/server/domain/ledger";
import { getLocale, getT, orNotFound, requireMerchant, pageTitle } from "@/server/page";
import { ProfileActions } from "@/features/customers/ProfileActions";
import { CustomerEditButton } from "@/features/customers/CustomerEditSheet";
import { notificationsForAccount } from "@/server/domain/notifications";
import { track } from "@/server/domain/analytics";
import type { TKey } from "@/i18n/translate";
import { formatDay, formatWhen } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { formatPhoneDisplay } from "@/lib/phone";
import { uuid } from "@/lib/validation";
import { customerFacts } from "@/server/intelligence/insights";
import { commerceState } from "@/server/commerce/config";
import { customer360 } from "@/server/commerce/crm";
import { CustomerCrm } from "@/features/commerce/CustomerCrm";

export const generateMetadata = pageTitle("titles.customer");

/** M14: who, how much, what to do. Balance comes straight from the account row kept in step with the ledger. */
export default async function CustomerProfile({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireMerchant();
  const id = uuid.safeParse((await params).id);
  if (!id.success) notFound();
  const [t, locale, db] = [await getT(), await getLocale(), await getDb()];
  const a = await orNotFound(getAccount(db, ctx, id.data));
  const [recent, messages, facts] = await Promise.all([
    listAccountLedger(db, { shopId: ctx.shop.id, accountId: a.id }, { limit: 3 }),
    notificationsForAccount(db, ctx.shop.id, a.id, 3),
    customerFacts(db, ctx, a.id).catch(() => null),
  ]);
  await track(db, "customer_viewed", ctx);
  // Phase 20 CRM panel: only when the shop activated CRM (progressive disclosure) and the role may keep notes.
  const crmOn = can(ctx.role, "crm.notes") && (await commerceState(db, ctx.shop.merchantId, ctx.shop.id)).some((f) => f.feature === "crm" && f.usable);
  const crm = crmOn ? await customer360(db, ctx, a.id) : null;
  const lastPayment = recent.items.find((x) => x.type === "payment");
  const active = a.status === "active";
  const restricted = a.status === "suspended";
  const canEdit = can(ctx.role, "customer.update");
  const msgKey = (m: { status: string; lastError: string | null }): TKey =>
    m.status === "skipped"
      ? m.lastError === "opted_out"
        ? "receipt.messageOptedOut"
        : "receipt.messageNoProvider"
      : (`receipt.message${m.status[0]!.toUpperCase()}${m.status.slice(1)}` as TKey);
  return (
    <>
      <Header
        title=""
        backHref="/m/carnet"
        backLabel={t("common.back")}
        actions={canEdit ? <CustomerEditButton accountId={a.id} name={a.name} notes={a.notes} restricted={restricted} /> : null}
      />
      <div className="scroll" style={{ gap: 14 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <span className="av lg" aria-hidden="true">
            {initials(a.name)}
          </span>
          <div className="grow">
            <h1 className="h2">{a.name}</h1>
            <bdi dir="ltr" className="cap num">
              {formatPhoneDisplay(a.phone)}
            </bdi>
          </div>
          <a className="ib box" href={`tel:${a.phone}`} aria-label={t("customer.call", { name: a.name })}>
            <Icon name="phone" size={20} />
          </a>
          <a className="ib box" href={`sms:${a.phone}`} aria-label={t("customer.message", { name: a.name })}>
            <Icon name="msg" size={20} />
          </a>
        </div>
        {a.notes ? (
          <p className="t2" style={{ margin: 0, display: "flex", gap: 8, alignItems: "flex-start" }}>
            <Icon name="tag" size={18} />
            <span>
              <span className="sr-only">{t("customer.notes")} : </span>
              {a.notes}
            </span>
          </p>
        ) : null}
        <div className="card pad stack-sm" style={{ gap: 10 }}>
          <div className="between">
            <span className="t2" style={{ fontWeight: 600, color: "var(--ink)" }}>
              {t("customer.owes", { name: a.name.split(" ")[0] ?? a.name })}
            </span>
            {a.label === "up_to_date" ? (
              <Badge tone="neutral" icon="clock">
                {t("status.upToDate")}
              </Badge>
            ) : (
              <AccountBadge label={a.label} locale={locale} />
            )}
          </div>
          <BigMoney minor={a.balanceMinor} locale={locale} />
          <LimitBar balanceMinor={a.balanceMinor} limitMinor={a.creditLimitMinor} locale={locale} />
          <PendingBalance accountId={a.id} confirmedMinor={a.balanceMinor} />
          <p className="cap" style={{ margin: 0 }}>
            {a.lastPaymentAt && lastPayment
              ? t("customer.lastPayment", { when: formatDay(a.lastPaymentAt, locale), amount: formatMoney(lastPayment.amountMinor, locale) })
              : a.lastPaymentAt
                ? t("customer.lastPaymentShort", { when: formatDay(a.lastPaymentAt, locale) })
                : t("customer.neverPaid")}
          </p>
        </div>
        {restricted ? (
          <p className="banner bg-neutral rounded" role="status">
            <Icon name="pause" size={20} />
            {t("customer.restrictedBanner", { name: a.name })}
          </p>
        ) : null}
        {active || restricted ? (
          <div className={active ? "row2" : undefined}>
            {active ? (
              <LinkButton href={`/m/sale?account=${a.id}`} variant="credit">
                <Icon name="up" stroke={2.4} />
                {t("home.credit")}
              </LinkButton>
            ) : null}
            {/* A restricted account can always be paid off. */}
            <LinkButton href={`/m/customers/${a.id}/pay`} variant="pay">
              <Icon name="down" stroke={2.4} />
              {t("home.payment")}
            </LinkButton>
          </div>
        ) : (
          <p className="banner bg-neutral rounded">
            <Icon name="pause" size={20} />
            {t("errors.ACCOUNT_INACTIVE")}
          </p>
        )}
        {facts ? (
          <section className="card pad stack-sm" aria-labelledby="facts-title" style={{ gap: 4 }}>
            <h2 className="lbl" id="facts-title" style={{ margin: 0 }}>
              {t("intel.factsTitle")}
            </h2>
            <ul className="t2" style={{ margin: 0, paddingInlineStart: 18 }}>
              {facts.paymentOverdue ? <li className="c-credit">{t("intel.overdue")}</li> : null}
              <li>
                {facts.daysSinceLastPayment === null
                  ? t("intel.noPayment")
                  : facts.daysSinceLastPayment === 0
                    ? t("intel.lastPaymentToday")
                    : t("intel.lastPaymentDays", { days: facts.daysSinceLastPayment })}
              </li>
              <li>
                {t("intel.last90", {
                  payments: facts.last90Days.payments,
                  paid: formatMoney(facts.last90Days.paidMinor, locale),
                  credits: facts.last90Days.credits,
                  credit: formatMoney(facts.last90Days.creditMinor, locale),
                })}
              </li>
              {facts.reminder ? (
                <li>{facts.reminder.allowed ? t("intel.reminderPossible") : t("intel.reminderNot", { reason: t(`intel.r_${facts.reminder.reasons[0]!}` as TKey) })}</li>
              ) : null}
            </ul>
          </section>
        ) : null}
        <ProfileActions
          accountId={a.id}
          name={a.name}
          balanceMinor={a.balanceMinor}
          limitMinor={a.creditLimitMinor}
          canChangeLimit={can(ctx.role, "limit.change")}
        />
        <div className="between">
          <h2 className="sec">{t("customer.history")}</h2>
          <Link className="cap" href={`/m/customers/${a.id}/history`}>
            {t("common.seeAll")}
          </Link>
        </div>
        {recent.items.length ? (
          <div className="list">
            {recent.items.map((x) => (
              <TxRow key={x.id} tx={x} locale={locale} showDay href={`/m/customers/${a.id}/history`} />
            ))}
          </div>
        ) : (
          <p className="card pad t2" style={{ margin: 0 }}>
            {t("empty.noHistory")}
          </p>
        )}
        {messages.length ? (
          <>
            <h2 className="sec">{t("customer.messages")}</h2>
            <div className="list">
              {messages.map((m) => (
                <div key={m.id} className="row static">
                  <span className={`ic-c ${m.status === "failed" ? "bg-err" : m.status === "delivered" ? "bg-pay" : m.status === "queued" ? "bg-sync" : "bg-neutral"}`}>
                    <Icon name="msg" size={20} />
                  </span>
                  <div className="grow">
                    <div className="t1">{t(`notifications.template_${m.template as "credit"}`)}</div>
                    <div className="cap">
                      {t(msgKey(m))} · {formatWhen(m.createdAt, locale, new Date(), ctx.shop.timezone)}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </>
        ) : null}
        {crm ? (
          <CustomerCrm
            canManagers={can(ctx.role, "customer.update")}
            data={{ accountId: a.id, tags: crm.profile.tags, segments: crm.profile.segments, notes: crm.interactions.map((n) => ({ id: n.id, category: n.category, body: n.body, visibility: n.visibility, createdAt: n.createdAt })), purchases: crm.purchases.length }}
          />
        ) : null}
      </div>
    </>
  );
}
