import { notFound } from "next/navigation";
import { getDb } from "@/server/db/client";
import { adminPage } from "@/server/admin/page";
import { INCIDENT_SEVERITIES, INCIDENT_STATUSES, incidentDetail } from "@/server/admin/incidents";
import { getSetting } from "@/server/admin/settings";
import { AppError } from "@/server/errors";
import { pageTitle } from "@/server/page";
import type { TKey } from "@/i18n/translate";
import { AdminForbidden } from "@/features/admin/Forbidden";
import { AdminAction } from "@/features/admin/AdminAction";
import { Dl, Pill, Section } from "@/features/admin/ui";
import { Ref, When, statusTone } from "@/features/admin/format";

export const generateMetadata = pageTitle("titles.admin");
export const dynamic = "force-dynamic";

export default async function IncidentPage({ params }: { params: Promise<{ id: string }> }) {
  const { allowed, t, actor, can } = await adminPage("incident.view");
  if (!allowed || !actor) return <AdminForbidden t={t} />;
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const db = await getDb();
  const d = await incidentDetail(db, actor, id).catch((e) => {
    if (e instanceof AppError && e.code === "NOT_FOUND") notFound();
    throw e;
  });
  const tz = await getSetting(db, "reporting_timezone");
  const i = d.incident;
  return (
    <>
      <div className="adm-section-head">
        <h1 className="h1">
          <Ref>{i.reference}</Ref> · {i.title}
        </h1>
        <Pill tone={statusTone(i.status)}>{t(`admin.is_${i.status}` as TKey)}</Pill>
      </div>
      {can!("incident.manage") ? (
        <div className="adm-actions">
          <AdminAction
            label={t("admin.updateIncident")}
            title={t("admin.updateIncident")}
            path={`/api/admin/incidents/${i.id}`}
            method="PATCH"
            reason={false}
            fields={[
              { name: "status", label: t("admin.status"), type: "select", initial: i.status, options: INCIDENT_STATUSES.map((s) => ({ value: s, label: t(`admin.is_${s}` as TKey) })) },
              { name: "severity", label: t("admin.severity"), type: "select", initial: i.severity, options: INCIDENT_SEVERITIES.map((s) => ({ value: s, label: t(`admin.sev_${s}` as TKey) })) },
              { name: "note", label: t("admin.note"), type: "textarea" },
              { name: "resolution", label: t("admin.resolution"), type: "textarea" },
            ]}
            done={t("admin.done")}
          />
        </div>
      ) : null}
      <Dl
        items={[
          [t("admin.severity"), t(`admin.sev_${i.severity}` as TKey)],
          [t("admin.service"), t(`admin.svc_${i.service}` as TKey)],
          [t("admin.impact"), i.impact],
          [t("admin.started"), <When key="s" at={i.startedAt} tz={tz} />],
          [t("admin.resolvedAt"), <When key="r" at={i.resolvedAt} tz={tz} />],
          [t("admin.resolution"), i.resolution ?? "—"],
        ]}
      />
      <Section title={t("admin.timeline")} id="tl">
        <ol className="adm-timeline">
          {d.timeline.map((e) => (
            <li key={e.id}>
              <div className="cap">
                <When at={e.createdAt} tz={tz} /> · {e.actorName ?? "—"} · {t(`admin.ev_${e.kind}` as TKey)}
                {e.fromValue || e.toValue ? <> · <Ref>{`${e.fromValue ?? "—"} → ${e.toValue ?? "—"}`}</Ref></> : null}
              </div>
              {e.body ? <p className="t2" style={{ margin: 0, whiteSpace: "pre-wrap" }}>{e.body}</p> : null}
            </li>
          ))}
        </ol>
      </Section>
    </>
  );
}
