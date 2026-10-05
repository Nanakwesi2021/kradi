import { getDb } from "@/server/db/client";
import { adminPage, plain } from "@/server/admin/page";
import { paymentOperations, reconciliationView } from "@/server/admin/ops";
import { adminFindPayments } from "@/server/domain/operations";
import { pageTitle } from "@/server/page";
import type { TKey } from "@/i18n/translate";
import { AdminForbidden } from "@/features/admin/Forbidden";
import { RunButton } from "@/features/admin/AdminAction";
import { AdminTable, FilterForm, Kpi, Pager, Pill, Section } from "@/features/admin/ui";
import { Mad, Ref, When, statusTone } from "@/features/admin/format";

export const generateMetadata = pageTitle("titles.admin");
export const dynamic = "force-dynamic";

/** Payment operations (§33) and reconciliation (§34). Reconciliation records findings; it never repairs. */
export default async function Payments({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { allowed, t, locale, actor, can } = await adminPage("payment.view");
  if (!allowed || !actor) return <AdminForbidden t={t} />;
  const sp = plain(await searchParams);
  const db = await getDb();
  const [ops, recon, found] = await Promise.all([paymentOperations(db, actor, sp), reconciliationView(db, actor), sp.q ? adminFindPayments(db, actor, { search: sp.q }) : Promise.resolve(null)]);
  const c = ops.counts;
  return (
    <>
      <h1 className="h1">{t("admin.navPayments")}</h1>
      <div className="adm-grid">
        {(["succeeded", "pending", "failed", "cancelled", "refunded", "reconciled", "unreconciled"] as const).map((k) => (
          <Kpi key={k} label={t(`admin.pg_${k}` as TKey)} value={c[k]} tone={k === "unreconciled" && c[k] ? "err" : undefined} href={k === "reconciled" ? undefined : `/admin/payments?status=${k}`} />
        ))}
      </div>
      <FilterForm
        label={t("admin.filters")}
        submit={t("admin.filter")}
        reset={t("admin.reset")}
        resetHref="/admin/payments"
        fields={[
          { name: "q", label: t("admin.paymentLookup"), type: "text", value: sp.q },
          { name: "status", label: t("admin.status"), type: "select", value: sp.status, options: [{ value: "", label: t("admin.all") }, ...["succeeded", "pending", "failed", "cancelled", "refunded", "unreconciled"].map((v) => ({ value: v, label: t(`admin.pg_${v}` as TKey) }))] },
          { name: "from", label: t("admin.from"), type: "date", value: sp.from },
          { name: "to", label: t("admin.to"), type: "date", value: sp.to },
        ]}
      />
      <AdminTable
        caption={t("admin.navPayments")}
        rows={found ? found.map((p) => ({ ...p, shopName: "" })) : ops.items}
        rowKey={(p) => p.id}
        empty={t("admin.emptyList")}
        columns={[
          { key: "r", label: t("admin.providerReference"), cell: (p) => <Ref>{p.providerReference ?? p.id.slice(0, 8)}</Ref> },
          { key: "pr", label: t("admin.provider"), cell: (p) => <Ref>{p.provider}</Ref> },
          { key: "a", label: t("admin.amount"), end: true, cell: (p) => <Mad minor={p.amountMinor} locale={locale} /> },
          { key: "s", label: t("admin.status"), cell: (p) => <Pill tone={statusTone(p.status)}>{t(`admin.ps_${p.status}` as TKey)}</Pill> },
          { key: "l", label: t("admin.ledger"), cell: (p) => <Pill tone={statusTone(p.ledgerStatus)}>{t(`admin.ls_${p.ledgerStatus}` as TKey)}</Pill> },
          { key: "d", label: t("admin.date"), cell: (p) => <When at={p.createdAt} tz={ops.timezone} /> },
        ]}
      />
      {!found ? <Pager next={ops.next} params={sp} path="/admin/payments" label={t("admin.nextPage")} /> : null}
      <Section title={t("admin.reconciliation")} id="recon" actions={can!("payment.reconcile") ? <RunButton label={t("admin.reconcile")} path="/api/admin/payments/reconcile" done={t("admin.done")} /> : null}>
        <div className="adm-grid">
          {(["MATCH", "MISMATCH", "MISSING_PROVIDER_RECORD", "MISSING_KREDI_RECORD"] as const).map((k) => (
            <Kpi key={k} label={t(`admin.rr_${k}` as TKey)} value={recon.summary[k]} tone={k !== "MATCH" && recon.summary[k] ? "err" : undefined} />
          ))}
        </div>
        <AdminTable
          caption={t("admin.reconciliation")}
          rows={recon.items.filter((i) => i.result !== "MATCH")}
          rowKey={(i) => i.id}
          empty={recon.runId ? t("admin.noDifferences") : t("admin.noRunYet")}
          columns={[
            { key: "res", label: t("admin.result"), cell: (i) => <Pill tone={statusTone(i.result)}>{t(`admin.rr_${i.result}` as TKey)}</Pill> },
            { key: "k", label: t("admin.detail"), cell: (i) => <Ref>{i.kind}</Ref> },
            { key: "ref", label: t("admin.providerReference"), cell: (i) => <Ref>{i.reference ?? "—"}</Ref> },
            { key: "e", label: t("admin.expectedAmount"), end: true, cell: (i) => <Mad minor={i.expectedAmountMinor} locale={locale} /> },
            { key: "p", label: t("admin.providerAmount"), end: true, cell: (i) => <Mad minor={i.providerAmountMinor} locale={locale} /> },
            { key: "st", label: t("admin.statuses"), cell: (i) => <Ref>{`${i.krediStatus ?? "—"} / ${i.providerStatus ?? "—"}`}</Ref> },
            { key: "d", label: t("admin.date"), cell: (i) => <When at={i.at} tz={ops.timezone} /> },
          ]}
        />
      </Section>
    </>
  );
}
