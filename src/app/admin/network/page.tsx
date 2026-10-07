import { getDb } from "@/server/db/client";
import { adminPage } from "@/server/admin/page";
import { getSetting } from "@/server/admin/settings";
import { pageTitle } from "@/server/page";
import { networkMetrics } from "@/server/network/analytics";
import { partnersOverview } from "@/server/network/partners";
import { AdminForbidden } from "@/features/admin/Forbidden";
import { AdminTable, Kpi, Notice, Pill, Section } from "@/features/admin/ui";
import { When } from "@/features/admin/format";
import { PartnerAdmin } from "@/features/network/PartnerAdmin";
import type { TKey } from "@/i18n/translate";

export const generateMetadata = pageTitle("anet.title");
export const dynamic = "force-dynamic";

/** Network administration (Phase 19 §49, §51): counts and partners. No customer relationship is ever listed here. */
export default async function AdminNetwork() {
  const { allowed, t, actor, can } = await adminPage("network.view");
  if (!allowed || !actor) return <AdminForbidden t={t} />;
  const db = await getDb();
  const [m, partners, tz] = await Promise.all([networkMetrics(db, actor), partnersOverview(db, actor), getSetting(db, "reporting_timezone")]);
  const canManage = can?.("network.manage") ?? false;
  return (
    <>
      <Section title={t("anet.title")} id="network">
        <Notice tone="neutral">{t("anet.intro")}</Notice>
        <div className="adm-kpis">
          <Kpi label={t("anet.members")} value={m.merchants.activeMembers} hint={`${t("anet.publicProfiles")}: ${m.merchants.publicProfiles}`} />
          <Kpi label={t("anet.connections30")} value={String(m.customers.connections30d)} hint={`${t("anet.revoked30")}: ${m.customers.revoked30d}`} />
          <Kpi label={t("anet.consents30")} value={String(m.customers.consentsGranted30d)} hint={`${t("anet.consentsRevoked30")}: ${m.customers.consentsRevoked30d}`} />
          <Kpi label={t("anet.partnersActive")} value={m.platform.partnersActive} hint={`${t("anet.partnerCalls7")}: ${m.platform.partnerApiCalls7d}`} />
          <Kpi label={t("anet.abuse")} value={m.abuse.rejectedConnectAttempts7d} hint={`${t("anet.dirLimited")}: ${m.abuse.directoryRateLimitedRequests7d}`} tone={m.abuse.rejectedConnectAttempts7d > 50 ? "warn" : "neutral"} />
        </div>
      </Section>
      <Section title={t("anet.partners")} id="partners">
        <AdminTable
          caption={t("anet.partners")}
          rows={partners}
          rowKey={(p) => p.id}
          empty={t("anet.noPartners")}
          columns={[
            { key: "n", label: t("anet.partner"), cell: (p) => <span><strong>{p.name}</strong><span className="cap" style={{ display: "block" }}>{p.organizationName ?? "—"} · {p.environment}</span></span> },
            { key: "s", label: t("anet.status"), cell: (p) => <Pill tone={p.lifecycleStatus === "active" ? "pay" : p.lifecycleStatus === "suspended" || p.lifecycleStatus === "revoked" ? "err" : "neutral"}>{t(`anet.st_${p.lifecycleStatus}` as TKey)}</Pill> },
            { key: "sc", label: t("anet.scopes"), cell: (p) => <span className="mono cap" dir="ltr">{(p.scopes.length ? p.scopes : p.requestedScopes).join(" ")}</span> },
            { key: "c", label: t("anet.contacts"), cell: (p) => <span className="cap" dir="ltr">{p.securityContact ?? "—"}</span> },
            { key: "u", label: t("anet.usage"), cell: (p) => `${p.usage7d.calls} / ${p.scopeDenials7d}` },
            { key: "d", label: t("anet.since"), cell: (p) => <When at={p.createdAt} tz={tz} /> },
            { key: "a", label: t("anet.actions"), cell: (p) => (canManage ? <PartnerAdmin id={p.id} status={p.lifecycleStatus} requested={p.requestedScopes} /> : null) },
          ]}
        />
      </Section>
    </>
  );
}
