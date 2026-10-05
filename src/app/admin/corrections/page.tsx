import Link from "next/link";
import { getDb } from "@/server/db/client";
import { adminPage, plain } from "@/server/admin/page";
import { listCorrections } from "@/server/admin/transactions";
import { getSetting } from "@/server/admin/settings";
import { pageTitle } from "@/server/page";
import type { TKey } from "@/i18n/translate";
import { AdminForbidden } from "@/features/admin/Forbidden";
import { AdminAction } from "@/features/admin/AdminAction";
import { AdminTable, FilterForm, Notice, Pill } from "@/features/admin/ui";
import { Mad, Ref, When, statusTone } from "@/features/admin/format";

export const generateMetadata = pageTitle("titles.admin");
export const dynamic = "force-dynamic";

/** Correction approvals (§23): a second person decides; nobody approves their own request. */
export default async function Corrections({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { allowed, t, locale, actor, can } = await adminPage("transaction.view");
  if (!allowed || !actor) return <AdminForbidden t={t} />;
  const sp = plain(await searchParams);
  const db = await getDb();
  const [rows, tz] = await Promise.all([listCorrections(db, actor, sp.status || undefined), getSetting(db, "reporting_timezone")]);
  return (
    <>
      <h1 className="h1">{t("admin.navCorrections")}</h1>
      <Notice tone="neutral">{t("admin.correctionsNote")}</Notice>
      <FilterForm
        label={t("admin.filters")}
        submit={t("admin.filter")}
        reset={t("admin.reset")}
        resetHref="/admin/corrections"
        fields={[{ name: "status", label: t("admin.status"), type: "select", value: sp.status, options: [{ value: "", label: t("admin.all") }, ...["pending", "executed", "rejected", "failed", "expired", "cancelled"].map((v) => ({ value: v, label: t(`admin.ap_${v}` as TKey) }))] }]}
      />
      <AdminTable
        caption={t("admin.navCorrections")}
        rows={rows}
        rowKey={(c) => c.id}
        empty={t("admin.emptyList")}
        columns={[
          { key: "tx", label: t("admin.reference"), cell: (c) => <Link href={`/admin/transactions/${c.targetId}`}><Ref>{(c.payload as { reference: string }).reference}</Ref></Link> },
          { key: "k", label: t("admin.correctionKind"), cell: (c) => <Ref>{(c.payload as { kind: string }).kind}</Ref> },
          { key: "a", label: t("admin.replacementAmount"), end: true, cell: (c) => { const v = (c.payload as { replacementAmountMinor: number | null }).replacementAmountMinor; return v ? <Mad minor={v} locale={locale} /> : "—"; } },
          { key: "r", label: t("admin.reason"), cell: (c) => c.reason },
          { key: "s", label: t("admin.status"), cell: (c) => <Pill tone={statusTone(c.status)}>{t(`admin.ap_${c.status}` as TKey)}</Pill> },
          { key: "d", label: t("admin.date"), cell: (c) => <When at={c.requestedAt} tz={tz} /> },
          {
            key: "x",
            label: t("admin.actions"),
            cell: (c) =>
              c.status === "pending" && can!("transaction.correct.approve") ? (
                <span className="adm-actions">
                  {c.requestedBy !== actor.userId ? (
                    <AdminAction label={t("admin.approve")} title={t("admin.approveTitle")} consequence={t("admin.approveEffect")} path={`/api/admin/corrections/${c.id}/approve`} reason={false} confirm danger done={t("admin.done")} />
                  ) : (
                    <span className="cap">{t("admin.ownRequest")}</span>
                  )}
                  <AdminAction label={t("admin.reject")} title={t("admin.rejectTitle")} path={`/api/admin/corrections/${c.id}/reject`} done={t("admin.done")} />
                </span>
              ) : (
                "—"
              ),
          },
        ]}
      />
    </>
  );
}
