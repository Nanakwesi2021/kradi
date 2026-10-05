import Link from "next/link";
import { getDb } from "@/server/db/client";
import { adminPage, plain } from "@/server/admin/page";
import { METRICS, REPORTS, runReport } from "@/server/reporting";
import { listMyExports } from "@/server/admin/exports";
import { AppError } from "@/server/errors";
import { pageTitle } from "@/server/page";
import type { TKey } from "@/i18n/translate";
import { AdminForbidden } from "@/features/admin/Forbidden";
import { AdminAction } from "@/features/admin/AdminAction";
import { AdminTable, FilterForm, Notice, Pill, Section } from "@/features/admin/ui";
import { Mad, Ref, statusTone } from "@/features/admin/format";

export const generateMetadata = pageTitle("titles.admin");
export const dynamic = "force-dynamic";

const RATE = new Set(["success_rate", "delivery_rate", "conflict_rate"]);

/** Reports (§37–40) from the reporting service, with definitions, timezone, filters and exports (§41–43). */
export default async function Reports({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { allowed, t, locale, actor, can } = await adminPage("report.view");
  if (!allowed || !actor) return <AdminForbidden t={t} />;
  const sp = plain(await searchParams);
  const kind = (REPORTS as readonly string[]).includes(sp.kind ?? "") ? sp.kind! : "transaction_volume";
  const db = await getDb();
  let report: Awaited<ReturnType<typeof runReport>> | null = null;
  let error: string | null = null;
  try {
    report = await runReport(db, actor, kind, sp);
  } catch (e) {
    if (!(e instanceof AppError)) throw e;
    error = t(`errors.${e.code}`);
  }
  const exports = can!("report.export") ? await listMyExports(db, actor) : [];
  const fmt = (col: string, v: unknown) =>
    v === null || v === undefined ? "—" : col.endsWith("_minor") ? <Mad minor={v as number} locale={locale} /> : RATE.has(col) ? `${v} %` : col === "status" ? t(`admin.ms_${v}` as TKey) : String(v);
  const filters = Object.fromEntries(Object.entries(sp).filter(([k, v]) => v && k !== "kind")) as Record<string, string>;
  return (
    <>
      <h1 className="h1">{t("admin.navReports")}</h1>
      <nav className="adm-actions" aria-label={t("admin.navReports")}>
        {REPORTS.map((r) => (
          <Link key={r} href={`/admin/reports?kind=${r}`} className={`btn sm ${r === kind ? "b-ink" : "b-ghost"}`} aria-current={r === kind ? "page" : undefined}>
            {t(`admin.rep_${r}` as TKey)}
          </Link>
        ))}
      </nav>
      <FilterForm
        label={t("admin.filters")}
        submit={t("admin.runReport")}
        reset={t("admin.reset")}
        resetHref={`/admin/reports?kind=${kind}`}
        fields={[
          { name: "kind", label: t("admin.report"), type: "select", value: kind, options: REPORTS.map((r) => ({ value: r, label: t(`admin.rep_${r}` as TKey) })) },
          { name: "from", label: t("admin.from"), type: "date", value: sp.from },
          { name: "to", label: t("admin.to"), type: "date", value: sp.to },
          { name: "merchantId", label: t("admin.merchantId"), type: "text", value: sp.merchantId },
          { name: "shopId", label: t("admin.shopId"), type: "text", value: sp.shopId },
          ...(kind === "transaction_volume"
            ? [
                { name: "type", label: t("admin.type"), type: "select" as const, value: sp.type, options: [{ value: "", label: t("admin.all") }, ...["credit", "payment", "reversal"].map((v) => ({ value: v, label: t(`admin.tx_${v}` as TKey) }))] },
                { name: "paymentMethod", label: t("admin.paymentMethod"), type: "select" as const, value: sp.paymentMethod, options: [{ value: "", label: t("admin.all") }, ...["cash", "card", "mobile_wallet", "bank_transfer", "other"].map((v) => ({ value: v, label: t(`admin.pm_${v}` as TKey) }))] },
              ]
            : []),
          ...(kind === "notification_delivery"
            ? [
                { name: "channel", label: t("admin.channel"), type: "select" as const, value: sp.channel, options: [{ value: "", label: t("admin.all") }, ...["sms", "whatsapp", "email", "push"].map((v) => ({ value: v, label: t(`admin.ch_${v}` as TKey) }))] },
                { name: "locale", label: t("admin.language"), type: "select" as const, value: sp.locale, options: [{ value: "", label: t("admin.all") }, { value: "en", label: "English" }, { value: "fr", label: "Français" }, { value: "ar", label: "العربية" }] },
              ]
            : []),
          ...(kind === "outstanding_credit" ? [{ name: "asOf", label: t("admin.asOf"), type: "date" as const, value: sp.asOf }] : []),
        ]}
      />
      {error ? <Notice tone="err">{error}</Notice> : null}
      {report ? (
        <Section
          title={t(`admin.rep_${kind}` as TKey)}
          id="rep"
          actions={
            can!("report.export") ? (
              <AdminAction label={t("admin.exportCsv")} title={t("admin.exportCsv")} consequence={t("admin.exportEffect")} path="/api/admin/exports" body={{ kind: `report:${kind}`, filters }} reason={false} done={t("admin.exportRequested")} />
            ) : null
          }
        >
          <p className="cap" style={{ margin: 0 }}>
            {t("admin.reportScope", { from: report.from, to: report.to, tz: report.timezone })}
          </p>
          <Notice tone="neutral">{t(`admin.repdef_${kind}` as TKey)}</Notice>
          <AdminTable
            caption={t(`admin.rep_${kind}` as TKey)}
            rows={[...report.rows, { __total: true, ...Object.fromEntries(report.columns.map((c, i) => [c, i === 0 ? t("admin.total") : (report!.totals[c] ?? null)])) }] as Record<string, unknown>[]}
            rowKey={(r) => (r.__total ? "total" : String(r[report!.columns[0]!]) + String(r.shop_id ?? r.merchant_id ?? ""))}
            empty={t("admin.emptyList")}
            columns={report.columns.map((c) => ({ key: c, label: t(`admin.col_${c}` as TKey), end: c !== report!.columns[0] && c !== "merchant" && c !== "shop" && c !== "status", cell: (r: Record<string, unknown>) => (r.__total ? <strong>{fmt(c, r[c])}</strong> : fmt(c, r[c])) }))}
          />
        </Section>
      ) : null}
      <Section title={t("admin.definitions")} id="defs">
        <dl className="card pad adm-dl">
          {Object.keys(METRICS).map((k) => (
            <div key={k} className="stack-sm" style={{ paddingBlock: 6 }}>
              <dt className="t1">{t(`admin.met_${k}` as TKey)}</dt>
              <dd className="t2" style={{ textAlign: "start" }}>{t(`admin.metdef_${k}` as TKey)}</dd>
            </div>
          ))}
        </dl>
      </Section>
      {can!("report.export") ? (
        <Section title={t("admin.myExports")} id="exp">
          {can!("report.export_pii") ? (
            <div className="adm-actions">
              <AdminAction label={t("admin.exportCustomers")} title={t("admin.exportCustomers")} consequence={t("admin.exportPiiEffect")} path="/api/admin/exports" body={{ kind: "customers", filters }} reason={false} confirm danger done={t("admin.exportRequested")} />
              <AdminAction label={t("admin.exportTransactionsPii")} title={t("admin.exportTransactionsPii")} consequence={t("admin.exportPiiEffect")} path="/api/admin/exports" body={{ kind: "transactions", filters, includePersonalData: true }} reason={false} confirm danger done={t("admin.exportRequested")} />
            </div>
          ) : null}
          <AdminAction label={t("admin.exportTransactions")} title={t("admin.exportTransactions")} consequence={t("admin.exportEffect")} path="/api/admin/exports" body={{ kind: "transactions", filters }} reason={false} done={t("admin.exportRequested")} />
          <AdminTable
            caption={t("admin.myExports")}
            rows={exports}
            rowKey={(e) => e.id}
            empty={t("admin.emptyList")}
            columns={[
              { key: "k", label: t("admin.report"), cell: (e) => <Ref>{e.kind}</Ref> },
              { key: "s", label: t("admin.status"), cell: (e) => <Pill tone={statusTone(e.status === "ready" ? "succeeded" : e.status)}>{t(`admin.ex_${e.status}` as TKey)}</Pill> },
              { key: "p", label: t("admin.personalData"), cell: (e) => (e.includesPersonalData ? t("admin.yes") : t("admin.no")) },
              { key: "n", label: t("admin.rows"), end: true, cell: (e) => e.rowCount ?? "—" },
              { key: "d", label: t("admin.actions"), cell: (e) =>
                  e.status === "ready" ? (
                    <a className="btn b-ghost sm" href={`/api/admin/exports/${e.id}`}>
                      {t("admin.download")}
                    </a>
                  ) : e.error ? (
                    <Ref>{e.error}</Ref>
                  ) : (
                    "—"
                  ),
              },
            ]}
          />
        </Section>
      ) : null}
    </>
  );
}
