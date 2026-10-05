import Link from "next/link";
import { getDb } from "@/server/db/client";
import { adminPage, plain } from "@/server/admin/page";
import { INCIDENT_SEVERITIES, SERVICES, listIncidents, serviceStatus } from "@/server/admin/incidents";
import { getSetting } from "@/server/admin/settings";
import { pageTitle } from "@/server/page";
import type { TKey } from "@/i18n/translate";
import { AdminForbidden } from "@/features/admin/Forbidden";
import { AdminAction } from "@/features/admin/AdminAction";
import { AdminTable, Kpi, Notice, Pill, Section } from "@/features/admin/ui";
import { Ref, When, statusTone } from "@/features/admin/format";

export const generateMetadata = pageTitle("titles.admin");
export const dynamic = "force-dynamic";

/** Platform incidents (§71) and the status model behind /api/status (§72). Not support cases. */
export default async function Incidents({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { allowed, t, actor, can } = await adminPage("incident.view");
  if (!allowed || !actor) return <AdminForbidden t={t} />;
  const sp = plain(await searchParams);
  const db = await getDb();
  const [rows, status, tz] = await Promise.all([listIncidents(db, actor, { open: sp.all !== "1" }), serviceStatus(db), getSetting(db, "reporting_timezone")]);
  return (
    <>
      <Section
        title={t("admin.navIncidents")}
        id="inc"
        actions={
          can!("incident.manage") ? (
            <AdminAction
              label={t("admin.declareIncident")}
              title={t("admin.declareIncident")}
              path="/api/admin/incidents"
              reason={false}
              size="md"
              fields={[
                { name: "title", label: t("admin.subject"), type: "text", required: true },
                { name: "severity", label: t("admin.severity"), type: "select", initial: "p3", options: INCIDENT_SEVERITIES.map((s) => ({ value: s, label: t(`admin.sev_${s}` as TKey) })) },
                { name: "service", label: t("admin.service"), type: "select", initial: "api", options: SERVICES.map((s) => ({ value: s, label: t(`admin.svc_${s}` as TKey) })) },
                { name: "impact", label: t("admin.impact"), type: "textarea", required: true },
              ]}
              done={t("admin.done")}
              next={(d) => `/admin/incidents/${(d as { id: string }).id}`}
            />
          ) : null
        }
      >
        <Notice tone="neutral">{t("admin.severityGuide")}</Notice>
        <div className="adm-grid">
          {status.map((s) => (
            <Kpi key={s.service} label={t(`admin.svc_${s.service}` as TKey)} value={t(`admin.pub_${s.status}` as TKey)} tone={s.status === "operational" ? "pay" : s.status === "degraded" ? "warn" : "err"} />
          ))}
        </div>
        <p className="cap">
          <Link href={sp.all === "1" ? "/admin/incidents" : "/admin/incidents?all=1"}>{sp.all === "1" ? t("admin.openOnly") : t("admin.showAll")}</Link>
        </p>
        <AdminTable
          caption={t("admin.navIncidents")}
          rows={rows}
          rowKey={(i) => i.id}
          empty={t("admin.noOpenIncidents")}
          columns={[
            { key: "r", label: t("admin.reference"), cell: (i) => <Link href={`/admin/incidents/${i.id}`}><Ref>{i.reference}</Ref></Link> },
            { key: "t", label: t("admin.subject"), cell: (i) => i.title },
            { key: "sev", label: t("admin.severity"), cell: (i) => <Pill tone={statusTone(i.severity)}>{t(`admin.sev_${i.severity}` as TKey)}</Pill> },
            { key: "svc", label: t("admin.service"), cell: (i) => t(`admin.svc_${i.service}` as TKey) },
            { key: "st", label: t("admin.status"), cell: (i) => <Pill tone={statusTone(i.status)}>{t(`admin.is_${i.status}` as TKey)}</Pill> },
            { key: "o", label: t("admin.owner"), cell: (i) => i.ownerName ?? "—" },
            { key: "s", label: t("admin.started"), cell: (i) => <When at={i.startedAt} tz={tz} /> },
          ]}
        />
      </Section>
    </>
  );
}
