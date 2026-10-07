import Link from "next/link";
import { adminPage } from "@/server/admin/page";
import type { AdminPermission } from "@/server/admin/rbac";
import type { TKey } from "@/i18n/translate";
import { AdminNav } from "@/features/admin/AdminNav";
import { LanguageSwitch } from "@/features/shell/AccountControls";

const NAV: { href: string; key: TKey; permission?: AdminPermission }[] = [
  { href: "/admin", key: "admin.navDashboard", permission: "dashboard.view" },
  { href: "/admin/health", key: "admin.navHealth", permission: "health.view" },
  { href: "/admin/search", key: "admin.navSearch" },
  { href: "/admin/intelligence", key: "adminIntel.nav", permission: "intelligence.view" },
  { href: "/admin/merchants", key: "admin.navMerchants", permission: "merchant.view" },
  { href: "/admin/customers", key: "admin.navCustomers", permission: "customer.view" },
  { href: "/admin/transactions", key: "admin.navTransactions", permission: "transaction.view" },
  { href: "/admin/corrections", key: "admin.navCorrections", permission: "transaction.view" },
  { href: "/admin/payments", key: "admin.navPayments", permission: "payment.view" },
  { href: "/admin/finance", key: "fin.nav", permission: "finance.view" },
  { href: "/admin/network", key: "anet.nav", permission: "network.view" },
  { href: "/admin/commerce", key: "acom.nav", permission: "commerce.view" },
  { href: "/admin/marketplace", key: "amp.nav", permission: "marketplace.view" },
  { href: "/admin/notifications", key: "admin.navNotifications", permission: "notification.view" },
  { href: "/admin/sync", key: "admin.navSync", permission: "sync.view" },
  { href: "/admin/support", key: "admin.navSupport", permission: "support.view" },
  { href: "/admin/incidents", key: "admin.navIncidents", permission: "incident.view" },
  { href: "/admin/reports", key: "admin.navReports", permission: "report.view" },
  { href: "/admin/audit", key: "admin.navAudit", permission: "audit.view" },
  { href: "/admin/security", key: "admin.navSecurity", permission: "security.view" },
  { href: "/admin/settings", key: "admin.navSettings", permission: "configuration.view" },
  { href: "/admin/admins", key: "admin.navAdmins", permission: "admin.view" },
];

/**
 * KREDI operations console (Phase 7). Only platform administrators get the
 * shell; the navigation shows what the role may open (the pages and APIs
 * check again). Wide layout on desktop, scrollable top navigation on phones.
 */
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const { actor, t, can } = await adminPage();
  if (!actor) {
    return (
      <main id="main" className="app">
        <div className="scroll">
          <div className="card pad" role="alert">
            <h1 className="h2">{t("admin.notAllowedTitle")}</h1>
            <p className="t2">{t("admin.forbidden")}</p>
            <Link className="btn b-ghost sm" href="/">
              {t("common.back")}
            </Link>
          </div>
        </div>
      </main>
    );
  }
  const items = NAV.filter((n) => !n.permission || can!(n.permission)).map((n) => ({ href: n.href, label: t(n.key) }));
  return (
    <div className="adm">
      <header className="adm-top">
        <div className="adm-brand">
          <strong>KREDI</strong> <span className="cap">{t("admin.consoleName")}</span>
        </div>
        <div className="adm-who">
          <span className="badge bg-neutral">{t(`admin.role_${actor.adminRole}` as TKey)}</span>
          <LanguageSwitch />
        </div>
      </header>
      <AdminNav items={items} label={t("admin.navLabel")} />
      <main id="main" className="adm-main">
        {children}
      </main>
    </div>
  );
}
