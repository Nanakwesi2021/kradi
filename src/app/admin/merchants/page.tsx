import Link from "next/link";
import { getDb } from "@/server/db/client";
import { adminPage, plain } from "@/server/admin/page";
import { searchMerchants, MERCHANT_STATUSES } from "@/server/admin/merchants";
import { getSetting } from "@/server/admin/settings";
import { pageTitle } from "@/server/page";
import type { TKey } from "@/i18n/translate";
import { AdminForbidden } from "@/features/admin/Forbidden";
import { AdminTable, FilterForm, Pager, Pill } from "@/features/admin/ui";
import { Ref, When, statusTone } from "@/features/admin/format";

export const generateMetadata = pageTitle("titles.admin");
export const dynamic = "force-dynamic";

/** Merchant list (§9–10): server-side search and status filter, one page at a time. */
export default async function Merchants({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { allowed, t, actor } = await adminPage("merchant.view");
  if (!allowed || !actor) return <AdminForbidden t={t} />;
  const sp = plain(await searchParams);
  const db = await getDb();
  const [r, tz] = await Promise.all([searchMerchants(db, actor, { q: sp.q, status: sp.status, cursor: sp.cursor }), getSetting(db, "reporting_timezone")]);
  return (
    <>
      <h1 className="h1">{t("admin.navMerchants")}</h1>
      <FilterForm
        label={t("admin.filters")}
        submit={t("admin.search")}
        reset={t("admin.reset")}
        resetHref="/admin/merchants"
        fields={[
          { name: "q", label: t("admin.merchantSearchHint"), type: "text", value: sp.q },
          { name: "status", label: t("admin.status"), type: "select", value: sp.status, options: [{ value: "", label: t("admin.all") }, ...MERCHANT_STATUSES.map((s) => ({ value: s, label: t(`admin.ms_${s}` as TKey) }))] },
        ]}
      />
      <AdminTable
        caption={t("admin.navMerchants")}
        rows={r.items}
        rowKey={(m) => m.id}
        empty={t("admin.emptyList")}
        columns={[
          { key: "ref", label: t("admin.reference"), cell: (m) => <Link href={`/admin/merchants/${m.id}`}><Ref>{m.reference}</Ref></Link> },
          { key: "name", label: t("admin.business"), cell: (m) => m.businessName },
          { key: "owner", label: t("admin.owner"), cell: (m) => <>{m.ownerName ?? "—"} <bdi dir="ltr" className="cap">{m.ownerPhone}</bdi></> },
          { key: "status", label: t("admin.status"), cell: (m) => <Pill tone={statusTone(m.status)}>{t(`admin.ms_${m.status}` as TKey)}</Pill> },
          { key: "shops", label: t("admin.shops"), end: true, cell: (m) => m.shops },
          { key: "customers", label: t("admin.customers"), end: true, cell: (m) => m.customers },
          { key: "created", label: t("admin.created"), cell: (m) => <When at={m.createdAt} tz={tz} /> },
        ]}
      />
      <Pager next={r.next} params={sp} path="/admin/merchants" label={t("admin.nextPage")} />
    </>
  );
}
