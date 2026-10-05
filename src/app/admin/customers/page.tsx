import Link from "next/link";
import { getDb } from "@/server/db/client";
import { adminPage, plain } from "@/server/admin/page";
import { searchCustomers } from "@/server/admin/customers";
import { pageTitle } from "@/server/page";
import type { TKey } from "@/i18n/translate";
import { AdminForbidden } from "@/features/admin/Forbidden";
import { AdminTable, FilterForm, Pager, Pill } from "@/features/admin/ui";
import { Mad, Ref, statusTone } from "@/features/admin/format";

export const generateMetadata = pageTitle("titles.admin");
export const dynamic = "force-dynamic";

/** Customer lookup (§18): needs a name, phone or reference — no browsing of everyone. */
export default async function Customers({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { allowed, t, locale, actor } = await adminPage("customer.view");
  if (!allowed || !actor) return <AdminForbidden t={t} />;
  const sp = plain(await searchParams);
  const r = await searchCustomers(await getDb(), actor, { q: sp.q, cursor: sp.cursor });
  return (
    <>
      <h1 className="h1">{t("admin.navCustomers")}</h1>
      <FilterForm label={t("admin.filters")} submit={t("admin.search")} reset={t("admin.reset")} resetHref="/admin/customers" fields={[{ name: "q", label: t("admin.customerSearchHint"), type: "text", value: sp.q }]} />
      {sp.q ? (
        <AdminTable
          caption={t("admin.navCustomers")}
          rows={r.items}
          rowKey={(c) => c.id}
          empty={t("admin.emptyList")}
          columns={[
            { key: "ref", label: t("admin.reference"), cell: (c) => <Link href={`/admin/customers/${c.id}`}><Ref>{c.reference}</Ref></Link> },
            { key: "n", label: t("admin.name"), cell: (c) => c.name },
            { key: "p", label: t("admin.phone"), cell: (c) => <bdi dir="ltr">{c.phone}</bdi> },
            { key: "s", label: t("admin.shop"), cell: (c) => <>{c.shopName} <span className="cap"><Ref>{c.merchantReference}</Ref></span></> },
            { key: "b", label: t("admin.balance"), end: true, cell: (c) => <Mad minor={c.balanceMinor} locale={locale} /> },
            { key: "st", label: t("admin.status"), cell: (c) => <Pill tone={statusTone(c.status)}>{t(`admin.ss_${c.status}` as TKey)}</Pill> },
          ]}
        />
      ) : (
        <p className="cap">{t("admin.customerSearchFirst")}</p>
      )}
      <Pager next={r.next} params={sp} path="/admin/customers" label={t("admin.nextPage")} />
    </>
  );
}
