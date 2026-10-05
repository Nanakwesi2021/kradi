import Link from "next/link";
import { notFound } from "next/navigation";
import { getDb } from "@/server/db/client";
import { adminPage } from "@/server/admin/page";
import { customerDetail } from "@/server/admin/customers";
import { getSetting } from "@/server/admin/settings";
import { AppError } from "@/server/errors";
import { pageTitle } from "@/server/page";
import type { TKey } from "@/i18n/translate";
import { LOCALE_META } from "@/i18n/config";
import { AdminForbidden } from "@/features/admin/Forbidden";
import { AdminTable, Dl, Pill, Section } from "@/features/admin/ui";
import { Mad, Ref, When, statusTone } from "@/features/admin/format";

export const generateMetadata = pageTitle("titles.admin");
export const dynamic = "force-dynamic";

/** Customer support view (§18–19). Masked phone unless allowed; the merchant's private note is never shown. */
export default async function CustomerPage({ params }: { params: Promise<{ id: string }> }) {
  const { allowed, t, locale, actor, can } = await adminPage("customer.view");
  if (!allowed || !actor) return <AdminForbidden t={t} />;
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const db = await getDb();
  const d = await customerDetail(db, actor, id).catch((e) => {
    if (e instanceof AppError && e.code === "NOT_FOUND") notFound();
    throw e;
  });
  const tz = await getSetting(db, "reporting_timezone");
  const a = d.account;
  return (
    <>
      <div className="adm-section-head">
        <h1 className="h1">{a.name}</h1>
        <Pill tone={statusTone(a.status)}>{t(`admin.ss_${a.status}` as TKey)}</Pill>
      </div>
      <div className="adm-two">
        <Dl
          items={[
            [t("admin.reference"), <Ref key="r">{a.reference}</Ref>],
            [t("admin.phone"), <bdi key="p" dir="ltr">{d.person.phone}</bdi>],
            [t("admin.shop"), can!("shop.view") ? <Link key="s" href={`/admin/shops/${d.shop.id}`}>{d.shop.name}</Link> : d.shop.name],
            [t("admin.merchant"), can!("merchant.view") ? <Link key="m" href={`/admin/merchants/${d.merchant.id}`}><Ref>{d.merchant.reference}</Ref> · {d.merchant.name}</Link> : d.merchant.name],
            [t("admin.balance"), <Mad key="b" minor={a.balanceMinor} locale={locale} />],
            [t("admin.creditLimit"), a.creditLimitMinor === null ? t("common.unlimited") : <Mad key="l" minor={a.creditLimitMinor} locale={locale} />],
          ]}
        />
        <Dl
          items={[
            [t("admin.messages"), d.person.smsOptOut ? t("admin.optedOut") : t(`admin.ch_${d.person.preferredChannel}` as TKey)],
            [t("admin.language"), d.person.preferredLocale ? LOCALE_META[d.person.preferredLocale].nativeName : "—"],
            [t("admin.privateNote"), a.hasNote ? t("admin.noteHidden") : t("admin.no")],
            [t("admin.lastPayment"), <When key="lp" at={a.lastPaymentAt} tz={tz} />],
            [t("admin.created"), <When key="c" at={a.createdAt} tz={tz} />],
          ]}
        />
      </div>
      <Section title={t("admin.history")} id="hist">
        <AdminTable
          caption={t("admin.history")}
          rows={d.ledger}
          rowKey={(r) => r.id}
          empty={t("admin.emptyList")}
          columns={[
            { key: "ref", label: t("admin.reference"), cell: (r) => (can!("transaction.view") ? <Link href={`/admin/transactions/${r.id}`}><Ref>{r.reference}</Ref></Link> : <Ref>{r.reference}</Ref>) },
            { key: "type", label: t("admin.type"), cell: (r) => t(`admin.tx_${r.type}` as TKey) },
            { key: "st", label: t("admin.status"), cell: (r) => <Pill tone={statusTone(r.status)}>{t(`admin.txs_${r.status}` as TKey)}</Pill> },
            { key: "amt", label: t("admin.amount"), end: true, cell: (r) => <Mad minor={r.amountMinor} locale={locale} /> },
            { key: "bal", label: t("admin.balanceAfter"), end: true, cell: (r) => <Mad minor={r.balanceAfterMinor} locale={locale} /> },
            { key: "at", label: t("admin.date"), cell: (r) => <When at={r.postedAt} tz={tz} /> },
          ]}
        />
      </Section>
      <div className="adm-two">
        <Section title={t("admin.onlinePayments")} id="pay">
          <AdminTable
            caption={t("admin.onlinePayments")}
            rows={d.payments}
            rowKey={(p) => p.id}
            empty={t("admin.emptyList")}
            columns={[
              { key: "s", label: t("admin.status"), cell: (p) => <Pill tone={statusTone(p.status)}>{t(`admin.ps_${p.status}` as TKey)}</Pill> },
              { key: "a", label: t("admin.amount"), end: true, cell: (p) => <Mad minor={p.amountMinor} locale={locale} /> },
              { key: "at", label: t("admin.date"), cell: (p) => <When at={p.createdAt} tz={tz} /> },
            ]}
          />
        </Section>
        <Section title={t("admin.navNotifications")} id="msg">
          <AdminTable
            caption={t("admin.navNotifications")}
            rows={d.notifications}
            rowKey={(n) => n.id}
            empty={t("admin.emptyList")}
            columns={[
              { key: "t", label: t("admin.type"), cell: (n) => <Ref>{n.template}</Ref> },
              { key: "s", label: t("admin.status"), cell: (n) => <Pill tone={statusTone(n.status)}>{t(`admin.ns_${n.status}` as TKey)}</Pill> },
              { key: "at", label: t("admin.date"), cell: (n) => <When at={n.createdAt} tz={tz} /> },
            ]}
          />
        </Section>
      </div>
      <Section title={t("admin.disputes")} id="disp">
        <AdminTable
          caption={t("admin.disputes")}
          rows={d.disputes}
          rowKey={(x) => x.id}
          empty={t("admin.emptyList")}
          columns={[
            { key: "r", label: t("admin.reason"), cell: (x) => <Ref>{x.reason}</Ref> },
            { key: "s", label: t("admin.status"), cell: (x) => <Pill tone={statusTone(x.status)}>{t(`admin.ds_${x.status}` as TKey)}</Pill> },
            { key: "at", label: t("admin.date"), cell: (x) => <When at={x.createdAt} tz={tz} /> },
          ]}
        />
      </Section>
    </>
  );
}
