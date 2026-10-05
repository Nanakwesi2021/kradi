import Link from "next/link";
import { getDb } from "@/server/db/client";
import { adminPage, plain } from "@/server/admin/page";
import { searchTransactions } from "@/server/admin/transactions";
import { pageTitle } from "@/server/page";
import type { TKey } from "@/i18n/translate";
import { AdminForbidden } from "@/features/admin/Forbidden";
import { AdminTable, FilterForm, Pager, Pill } from "@/features/admin/ui";
import { Mad, Ref, When, statusTone } from "@/features/admin/format";

export const generateMetadata = pageTitle("titles.admin");
export const dynamic = "force-dynamic";

/** Global transaction search (§20). */
export default async function Transactions({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { allowed, t, locale, actor } = await adminPage("transaction.view");
  if (!allowed || !actor) return <AdminForbidden t={t} />;
  const sp = plain(await searchParams);
  const r = await searchTransactions(await getDb(), actor, sp);
  const all = { value: "", label: t("admin.all") };
  return (
    <>
      <h1 className="h1">{t("admin.navTransactions")}</h1>
      <FilterForm
        label={t("admin.filters")}
        submit={t("admin.search")}
        reset={t("admin.reset")}
        resetHref="/admin/transactions"
        fields={[
          { name: "reference", label: t("admin.reference"), type: "text", value: sp.reference, placeholder: "K-…" },
          { name: "type", label: t("admin.type"), type: "select", value: sp.type, options: [all, ...["credit", "payment", "reversal"].map((v) => ({ value: v, label: t(`admin.tx_${v}` as TKey) }))] },
          { name: "status", label: t("admin.status"), type: "select", value: sp.status, options: [all, ...["posted", "reversed"].map((v) => ({ value: v, label: t(`admin.txs_${v}` as TKey) }))] },
          { name: "source", label: t("admin.source"), type: "select", value: sp.source, options: [all, ...["merchant_app", "offline_sync", "customer_app", "payment_provider", "admin_correction"].map((v) => ({ value: v, label: t(`admin.src_${v}` as TKey) }))] },
          { name: "from", label: t("admin.from"), type: "date", value: sp.from },
          { name: "to", label: t("admin.to"), type: "date", value: sp.to },
          { name: "merchantId", label: t("admin.merchantId"), type: "text", value: sp.merchantId },
          { name: "shopId", label: t("admin.shopId"), type: "text", value: sp.shopId },
          { name: "accountId", label: t("admin.customerId"), type: "text", value: sp.accountId },
        ]}
      />
      <p className="cap" style={{ margin: 0 }}>
        {t("admin.datesIn", { tz: r.timezone })}
      </p>
      <AdminTable
        caption={t("admin.navTransactions")}
        rows={r.items}
        rowKey={(x) => x.id}
        empty={t("admin.emptyList")}
        columns={[
          { key: "ref", label: t("admin.reference"), cell: (x) => <Link href={`/admin/transactions/${x.id}`}><Ref>{x.reference}</Ref></Link> },
          { key: "m", label: t("admin.merchant"), cell: (x) => <Ref>{x.merchantReference}</Ref> },
          { key: "s", label: t("admin.shop"), cell: (x) => x.shopName },
          { key: "c", label: t("admin.customer"), cell: (x) => x.customerName },
          { key: "t", label: t("admin.type"), cell: (x) => t(`admin.tx_${x.type}` as TKey) },
          { key: "a", label: t("admin.amount"), end: true, cell: (x) => <Mad minor={x.amountMinor} locale={locale} /> },
          { key: "st", label: t("admin.status"), cell: (x) => <Pill tone={statusTone(x.status)}>{t(`admin.txs_${x.status}` as TKey)}</Pill> },
          { key: "d", label: t("admin.date"), cell: (x) => <When at={x.createdAt} tz={r.timezone} /> },
          { key: "who", label: t("admin.actor"), cell: (x) => x.actorName ?? t(`admin.src_${x.source}` as TKey) },
        ]}
      />
      <Pager next={r.next} params={sp} path="/admin/transactions" label={t("admin.nextPage")} />
    </>
  );
}
