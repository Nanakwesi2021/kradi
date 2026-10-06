import { getDb } from "@/server/db/client";
import { adminPage } from "@/server/admin/page";
import { platformHealth } from "@/server/admin/health";
import { getSetting } from "@/server/admin/settings";
import { pageTitle } from "@/server/page";
import type { TKey } from "@/i18n/translate";
import { AdminForbidden } from "@/features/admin/Forbidden";
import { AdminTable, Section } from "@/features/admin/ui";
import { When } from "@/features/admin/format";

export const generateMetadata = pageTitle("titles.admin");
export const dynamic = "force-dynamic";

/** Platform health (§8): one status per service, with the measured signals behind it. */
export default async function Health() {
  const { allowed, t, actor } = await adminPage("health.view");
  if (!allowed || !actor) return <AdminForbidden t={t} />;
  const db = await getDb();
  const h = await platformHealth(db, actor);
  const tz = await getSetting(db, "reporting_timezone");
  return (
    <>
      <h1 className="h1">{t("admin.navHealth")}</h1>
      <p className="t1" role="status">
        {t("admin.overall")}: <strong className={`st-${h.overall}`}>{t(`admin.hs_${h.overall}` as TKey)}</strong> · <When at={h.checkedAt} tz={tz} />
      </p>
      <Section title={t("admin.services")} id="svc">
        <AdminTable
          caption={t("admin.services")}
          rowKey={(r) => r.service}
          empty={t("admin.emptyList")}
          rows={[...h.services]}
          columns={[
            { key: "s", label: t("admin.service"), cell: (r) => t(`admin.svc_${r.service}` as TKey) },
            { key: "st", label: t("admin.status"), cell: (r) => <strong className={`st-${r.status}`}>{t(`admin.hs_${r.status}` as TKey)}</strong> },
            {
              key: "sig",
              label: t("admin.signals"),
              cell: (r) => (
                <span className="mono cap">
                  {Object.entries(r.signals)
                    .map(([k, v]) => `${k}=${v === null || v === undefined ? "—" : typeof v === "object" ? JSON.stringify(v) : String(v)}`)
                    .join(" · ")}
                </span>
              ),
            },
          ]}
        />
      </Section>
      <p className="cap">{t("admin.healthNote")}</p>
    </>
  );
}
