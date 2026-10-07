import { getDb } from "@/server/db/client";
import { adminPage } from "@/server/admin/page";
import { pageTitle } from "@/server/page";
import { commerceOverview } from "@/server/commerce/admin";
import { AdminForbidden } from "@/features/admin/Forbidden";
import { AdminTable, Kpi, Notice, Section } from "@/features/admin/ui";
import type { TKey } from "@/i18n/translate";

export const generateMetadata = pageTitle("acom.title");
export const dynamic = "force-dynamic";

/** Commerce administration (Phase 20 §90–§91): adoption, activity, exceptions. Counts only; no customer data; no write. */
export default async function AdminCommerce() {
  const { allowed, t, actor } = await adminPage("commerce.view");
  if (!allowed || !actor) return <AdminForbidden t={t} />;
  const db = await getDb();
  const o = await commerceOverview(db, actor);
  const a = o.adoption ?? {};
  const x = o.exceptions ?? {};
  const act = o.activity ?? {};
  return (
    <>
      <Section title={t("acom.title")} id="commerce">
        <Notice tone="neutral">{t("acom.intro")}</Notice>
        <div className="adm-kpis">
          <Kpi label={t("acom.merchants")} value={a.activeMerchants ?? 0} hint={(["pos", "inventory", "cash", "crm", "procurement", "orders", "automation"] as const).map((f) => `${t(`com.f_${f}` as TKey)}: ${a[f] ?? 0}`).join(" · ")} />
          <Kpi label={t("acom.sales24h")} value={act.sales24h ?? 0} hint={`${t("acom.offline24h")}: ${act.offlineSales24h ?? 0} · ${t("acom.returns24h")}: ${act.returns24h ?? 0}`} />
          <Kpi label={t("acom.rejected24h")} value={act.rejectedSales24h ?? 0} tone={(act.rejectedSales24h ?? 0) > 20 ? "warn" : undefined} />
        </div>
      </Section>
      <Section title={t("acom.exceptions")} id="exceptions">
        <div className="adm-kpis">
          {(["negativeStockLines", "transferDiscrepancies", "countsAwaitingReview", "cashVariancesToReview", "offlinePriceDifferences", "failedImports", "staleApprovals"] as const).map((k) => (
            <Kpi key={k} label={t(`acom.x_${k}` as TKey)} value={x[k] ?? 0} tone={(x[k] ?? 0) > 0 ? "warn" : undefined} />
          ))}
        </div>
      </Section>
      <Section title={t("acom.failedAutomations")} id="automations">
        <AdminTable
          caption={t("acom.failedAutomations")}
          rows={o.failedAutomations}
          rowKey={(r) => r.id}
          empty={t("acom.noFailed")}
          columns={[
            { key: "shop", label: t("acom.shop"), cell: (r) => <bdi dir="ltr">{r.shopId.slice(0, 8)}</bdi> },
            { key: "trigger", label: t("acom.trigger"), cell: (r) => t(`com.tr_${r.trigger}` as TKey) },
            { key: "action", label: t("acom.action"), cell: (r) => t(`com.ac_${r.action}` as TKey) },
            { key: "failures", label: t("acom.failures"), cell: (r) => r.failures, end: true },
          ]}
        />
      </Section>
    </>
  );
}
