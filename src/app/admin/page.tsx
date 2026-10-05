import Link from "next/link";
import { getDb } from "@/server/db/client";
import { adminPage } from "@/server/admin/page";
import { dashboard } from "@/server/reporting";
import { evaluateAlerts } from "@/server/domain/operations";
import { pageTitle } from "@/server/page";
import type { TKey } from "@/i18n/translate";
import { AdminForbidden } from "@/features/admin/Forbidden";
import { Kpi, Notice, Section } from "@/features/admin/ui";
import { Mad } from "@/features/admin/format";

export const generateMetadata = pageTitle("titles.admin");
export const dynamic = "force-dynamic";

/** "What is happening across KREDI right now?" (§7) — operational signals first, from the reporting service. */
export default async function AdminDashboard() {
  const { allowed, t, locale, actor, can } = await adminPage("dashboard.view");
  if (!allowed || !actor) return <AdminForbidden t={t} />;
  const db = await getDb();
  const d = await dashboard(db, actor);
  const alerts = can!("health.view") ? await evaluateAlerts(db, actor) : null;
  return (
    <>
      <h1 className="h1">{t("admin.navDashboard")}</h1>
      <p className="cap" style={{ margin: 0 }}>
        {t("admin.timezoneNote", { tz: d.timezone, day: d.day })}
      </p>
      {alerts ? (
        <Section title={t("admin.alerts")} id="alerts">
          {alerts.length ? (
            <ul className="list" style={{ margin: 0, padding: 0, listStyle: "none" }}>
              {alerts.map((a) => (
                <li key={a.id} className="row static">
                  <span className={`badge bg-${a.severity === "critical" ? "err" : "warn"}`}>{t(a.severity === "critical" ? "admin.severityCritical" : "admin.severityWarning")}</span>
                  <span className="grow">{t(`admin.alert_${a.id}` as TKey, { value: a.value })}</span>
                </li>
              ))}
            </ul>
          ) : (
            <Notice tone="neutral">{t("admin.noAlerts")}</Notice>
          )}
        </Section>
      ) : null}
      <Section title={t("admin.signalsNow")} id="signals">
        <div className="adm-grid">
          <Kpi label={t("admin.kpiFailedPayments")} value={d.payments.failedToday} tone={d.payments.failedToday ? "err" : undefined} href={can!("payment.view") ? "/admin/payments?status=failed" : undefined} />
          <Kpi label={t("admin.kpiPendingPayments")} value={d.payments.pending} href={can!("payment.view") ? "/admin/payments?status=pending" : undefined} />
          <Kpi label={t("admin.kpiNeedsReview")} value={d.payments.needsReview} tone={d.payments.needsReview ? "err" : undefined} />
          <Kpi label={t("admin.kpiFailedNotifications")} value={d.failedNotifications24h} tone={d.failedNotifications24h ? "warn" : undefined} href={can!("notification.view") ? "/admin/notifications?status=failed" : undefined} />
          <Kpi label={t("admin.kpiPendingSync")} value={d.sync.pendingReported} hint={t("admin.kpiDevices", { n: d.sync.devicesWithPending })} href={can!("sync.view") ? "/admin/sync" : undefined} />
          <Kpi label={t("admin.kpiSystemErrors")} value={d.systemErrorsSinceStart} hint={t("admin.sinceStart")} tone={d.systemErrorsSinceStart ? "warn" : undefined} />
          <Kpi label={t("admin.kpiSecurityEvents")} value={d.securityEvents24h} href={can!("security.view") ? "/admin/security" : undefined} />
        </div>
      </Section>
      <Section title={t("admin.today")} id="today">
        <div className="adm-grid">
          <Kpi label={t("admin.kpiTransactionsToday")} value={d.today.transactions} />
          <Kpi label={t("admin.kpiCreditToday")} value={<Mad minor={d.today.creditMinor} locale={locale} />} />
          <Kpi label={t("admin.kpiPaymentsToday")} value={<Mad minor={d.today.paymentsMinor} locale={locale} />} />
          <Kpi label={t("admin.kpiOutstanding")} value={<Mad minor={d.outstandingMinor} locale={locale} />} hint={t("admin.def_outstanding_short")} />
        </div>
      </Section>
      <Section title={t("admin.platform")} id="platform">
        <div className="adm-grid">
          <Kpi label={t("admin.kpiMerchants")} value={d.merchants.total} href={can!("merchant.view") ? "/admin/merchants" : undefined} />
          <Kpi label={t("admin.kpiActiveMerchants")} value={d.merchants.active} />
          <Kpi label={t("admin.kpiSuspendedMerchants")} value={d.merchants.suspended} tone={d.merchants.suspended ? "warn" : undefined} href={can!("merchant.view") ? "/admin/merchants?status=suspended" : undefined} />
          <Kpi label={t("admin.kpiRestrictedMerchants")} value={d.merchants.restricted} />
          <Kpi label={t("admin.kpiShops")} value={d.shops} />
          <Kpi label={t("admin.kpiActiveCustomers")} value={d.activeCustomers} hint={t("admin.def_active_customers_short")} />
        </div>
      </Section>
      {can!("health.view") ? (
        <p className="cap">
          <Link href="/admin/health">{t("admin.navHealth")}</Link>
        </p>
      ) : null}
    </>
  );
}
