import Link from "next/link";
import { eq } from "drizzle-orm";
import { Header } from "@/components/ui/Header";
import { Icon } from "@/components/ui/Icon";
import { Money } from "@/components/ui/Money";
import { EmptyState } from "@/components/ui/States";
import { getDb } from "@/server/db/client";
import { regions as regionsTable } from "@/server/db/schema";
import { getLocale, getT, requireActor, pageTitle } from "@/server/page";
import { loadMerchantContext } from "@/server/auth/context";
import { myOrganizations, orgCan, orgContext } from "@/server/org/scope";
import { orgAudit, orgBilling, orgReport, type Period } from "@/server/org/reports";
import { listStaff } from "@/server/org/members";
import { entitled, limitsFor, usage } from "@/server/org/entitlements";
import { AddRegionForm, AddShopForm, InviteForm, RegionSelect, StaffActions } from "@/features/org/OrgForms";
import { formatWhen } from "@/lib/dates";
import type { TKey } from "@/i18n/translate";

export const generateMetadata = pageTitle("org.title");
export const dynamic = "force-dynamic";

const PERIODS: { p: Period; key: TKey }[] = [
  { p: "today", key: "org.today" },
  { p: "7d", key: "org.last7" },
  { p: "30d", key: "org.last30" },
];

/**
 * Organization console (Phase 13 §24, §78): organization → regions → shops →
 * staff → reports, for people with an organization role. Every block is
 * loaded through the same role × scope checks as the API; figures are
 * aggregates from the shops' ledgers, never customer lists.
 */
export default async function OrgPage({ searchParams }: { searchParams: Promise<{ org?: string; period?: string }> }) {
  const actor = await requireActor();
  const [t, locale, db] = [await getT(), await getLocale(), await getDb()];
  const sp = await searchParams;
  const orgs = await myOrganizations(db, actor);
  const hasShop = Boolean(await loadMerchantContext(db, actor));
  const back = hasShop ? { backHref: "/m/more", backLabel: t("common.back") } : {};
  if (!orgs.length) {
    return (
      <div className="app">
        <Header title={t("org.title")} {...back} />
        <EmptyState icon="store" title={t("org.title")} body={t("org.noAccess")} />
      </div>
    );
  }
  const ctx = await orgContext(db, actor, sp.org ?? orgs[0]!.merchantId);
  const period = PERIODS.find((x) => x.p === sp.period)?.p ?? "7d";
  const can = (p: Parameters<typeof orgCan>[1]) => orgCan(ctx.role, p);
  const [report, staff, regionRows, billing, audit, limits, used] = await Promise.all([
    orgReport(db, ctx, { period }),
    listStaff(db, ctx),
    db.select({ id: regionsTable.id, name: regionsTable.name }).from(regionsTable).where(eq(regionsTable.merchantId, ctx.merchantId)),
    can("org.view_billing") ? orgBilling(db, ctx) : Promise.resolve(null),
    can("org.view_audit") ? orgAudit(db, ctx) : Promise.resolve([]),
    limitsFor(db, ctx.merchantId),
    usage(db, ctx.merchantId),
  ]);
  const shopName = new Map(report.shops.map((s) => [s.shopId, s.name]));
  const regionName = new Map(regionRows.map((r) => [r.id, r.name]));
  const shopsOpt = report.shops.map((s) => ({ id: s.shopId, name: s.name }));
  const regionsOpt = ctx.role === "regional_manager" ? regionRows.filter((r) => r.id === ctx.regionId) : regionRows;
  const canAddShop = can("org.manage_shops") && entitled(limits, "multi_shop") && used.shops < limits.maxShops;
  const canAddRegion = can("org.manage_regions") && entitled(limits, "regions") && used.regions < limits.maxRegions;
  const growthPaused = ["past_due", "cancelled", "paused"].includes(limits.billingStatus);
  const qs = (p: Period) => `/org?${new URLSearchParams({ ...(orgs.length > 1 ? { org: ctx.merchantId } : {}), period: p })}`;

  return (
    <div className="app">
      <Header title={ctx.name} eyebrow={t(`org.role_${ctx.role}` as TKey)} {...back} />
      <div className="scroll" style={{ gap: 16 }}>
        {orgs.length > 1 ? (
          <nav className="chips" aria-label={t("org.title")}>
            {orgs.map((o) => (
              <Link key={o.merchantId} className="chip" aria-current={o.merchantId === ctx.merchantId ? "page" : undefined} href={`/org?org=${o.merchantId}`}>
                {o.name}
              </Link>
            ))}
          </nav>
        ) : null}
        {growthPaused ? (
          <p className="banner bg-warn rounded" role="status" style={{ margin: 0 }}>
            {t("org.billingInactive")}
          </p>
        ) : null}

        <nav className="chips" aria-label={t("org.last7")}>
          {PERIODS.map((x) => (
            <Link key={x.p} className="chip" href={qs(x.p)} aria-current={x.p === period ? "page" : undefined}>
              {t(x.key)}
            </Link>
          ))}
        </nav>

        <section className="card" aria-label={t(PERIODS.find((x) => x.p === period)!.key)} style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))" }}>
          {[
            { label: t("org.credit"), node: <Money minor={report.totals.creditMinor} locale={locale} className="t1 c-credit" /> },
            { label: t("org.repayments"), node: <Money minor={report.totals.paymentsMinor} locale={locale} className="t1 c-pay" /> },
            { label: t("org.outstanding"), node: <Money minor={report.totals.outstandingMinor} locale={locale} className="t1" /> },
            { label: t("org.activeShops"), node: <span className="t1 num">{`${report.totals.activeShops} / ${report.totals.shops}`}</span> },
            { label: t("org.activeCustomers"), node: <span className="t1 num">{report.totals.activeCustomers30d}</span> },
            { label: t("org.supportOpen"), node: <span className="t1 num">{report.totals.openSupportCases}</span> },
          ].map((k, i) => (
            <div key={k.label} style={{ padding: "12px 14px", borderBottom: i < 4 ? "1px solid var(--line)" : undefined, borderInlineEnd: i % 2 === 0 ? "1px solid var(--line)" : undefined, minWidth: 0 }}>
              <div className="cap">{k.label}</div>
              {k.node}
            </div>
          ))}
        </section>
        <p className="cap" style={{ margin: 0 }}>
          {t("org.figuresNote")}
        </p>
        {can("org.reports") ? (
          <a className="cap" href={`/api/org/${ctx.merchantId}/reports/export?period=${period}`} style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>
            <Icon name="receipt" size={16} />
            {t("org.export")}
          </a>
        ) : null}

        {regionRows.length || canAddRegion ? (
          <section aria-labelledby="org-regions" className="stack-sm">
            <h2 className="sec" id="org-regions">
              {t("org.regions")}
            </h2>
            {regionRows.length ? (
              <div className="list">
                {report.regions.map((r) => (
                  <div key={r.regionId ?? "none"} className="row static">
                    <div className="grow">
                      <div className="t1">{r.name ? <bdi>{r.name}</bdi> : t("org.noRegion")}</div>
                      <div className="cap">
                        {`${t("org.shops")}: ${r.shops} · ${t("org.repayments")}: `}
                        <Money minor={r.paymentsMinor} locale={locale} />
                      </div>
                    </div>
                    <Money minor={r.outstandingMinor} locale={locale} className="t1" />
                  </div>
                ))}
              </div>
            ) : null}
            {canAddRegion ? <AddRegionForm orgId={ctx.merchantId} /> : null}
          </section>
        ) : null}

        <section aria-labelledby="org-shops" className="stack-sm">
          <h2 className="sec" id="org-shops">
            {t("org.shops")}
          </h2>
          <div className="list">
            {report.shops.map((s) => (
              <div key={s.shopId} className="row static">
                <span className={`ic-c ${s.quiet ? "bg-warn" : "bg-neutral"}`} aria-hidden="true">
                  <Icon name="store" size={20} />
                </span>
                <div className="grow" style={{ minWidth: 0 }}>
                  <div className="t1">
                    <bdi>{s.name}</bdi>
                  </div>
                  <div className="cap" style={{ whiteSpace: "normal" }}>
                    {s.regionId ? `${regionName.get(s.regionId) ?? ""} · ` : ""}
                    {`${t("org.credit")} `}
                    <Money minor={s.creditMinor} locale={locale} />
                    {` · ${t("org.repayments")} `}
                    <Money minor={s.paymentsMinor} locale={locale} />
                    {` · ${t("org.staff")} ${s.activeStaff}`}
                    {s.quiet ? ` · ${t("org.quiet")}` : ""}
                  </div>
                </div>
                <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 6 }}>
                  <Money minor={s.outstandingMinor} locale={locale} className="t1" />
                  {can("org.manage_regions") && regionRows.length ? <RegionSelect orgId={ctx.merchantId} shopId={s.shopId} shopName={s.name} regionId={s.regionId} regions={regionRows} /> : null}
                </div>
              </div>
            ))}
          </div>
          {canAddShop ? <AddShopForm orgId={ctx.merchantId} shops={shopsOpt} regions={regionsOpt} /> : null}
        </section>

        <section aria-labelledby="org-staff" className="stack-sm">
          <h2 className="sec" id="org-staff">
            {t("org.staff")}
          </h2>
          <div className="list">
            {staff.staff.map((m) => (
              <div key={m.id} className="row static" style={{ flexWrap: "wrap" }}>
                <div className="grow" style={{ minWidth: 0 }}>
                  <div className="t1">
                    <bdi>{m.name}</bdi>
                  </div>
                  <div className="cap">{`${t(`org.role_${m.role}` as TKey)} · ${shopName.get(m.shopId) ?? ""} · ${t(`org.status_${m.status}` as TKey)}`}</div>
                </div>
                {can("org.manage_staff") && m.status === "active" && m.userId !== actor.userId && m.role !== "owner" ? (
                  <StaffActions orgId={ctx.merchantId} userId={m.userId} staffId={m.id} name={m.name} shopId={m.shopId} shopName={shopName.get(m.shopId) ?? null} orgName={ctx.name} shops={shopsOpt} canTransfer />
                ) : null}
              </div>
            ))}
          </div>
          {staff.members.length ? (
            <>
              <h3 className="lbl">{t("org.members")}</h3>
              <div className="list">
                {staff.members.map((m) => (
                  <div key={m.id} className="row static" style={{ flexWrap: "wrap" }}>
                    <div className="grow">
                      <div className="t1">{m.name ?? "—"}</div>
                      <div className="cap">{`${t(`org.role_${m.role}` as TKey)}${m.regionId ? ` · ${regionName.get(m.regionId) ?? ""}` : ""} · ${t(`org.status_${m.status}` as TKey)}`}</div>
                    </div>
                    {can("org.manage_staff") && m.status === "active" && m.role !== "org_owner" && m.userId !== actor.userId && (m.role !== "org_admin" || ctx.role === "org_owner") ? (
                      <StaffActions orgId={ctx.merchantId} userId={m.userId} staffId={null} name={m.name ?? ""} shopId={null} shopName={null} orgName={ctx.name} shops={shopsOpt} canTransfer={false} />
                    ) : null}
                  </div>
                ))}
              </div>
            </>
          ) : null}
          {staff.pending.length ? (
            <>
              <h3 className="lbl">{t("org.pendingInvites")}</h3>
              <ul className="cap" style={{ margin: 0, paddingInlineStart: 18 }}>
                {staff.pending.map((p) => (
                  <li key={p.id}>{`${p.name} · ${t(`org.role_${p.role}` as TKey)}${p.shopId ? ` · ${shopName.get(p.shopId) ?? ""}` : ""}`}</li>
                ))}
              </ul>
            </>
          ) : null}
          {can("org.manage_staff") && !growthPaused ? <InviteForm orgId={ctx.merchantId} shops={shopsOpt} regions={regionsOpt} canInviteAdmin={ctx.role === "org_owner"} /> : null}
        </section>

        {billing ? (
          <section aria-labelledby="org-billing" className="card pad stack-sm">
            <h2 className="sec" id="org-billing" style={{ margin: 0 }}>
              {t("org.billing")}
            </h2>
            <p className="t2" style={{ margin: 0 }}>
              {t("org.payer")}
            </p>
            <dl style={{ display: "grid", gridTemplateColumns: "1fr auto", gap: "4px 12px", margin: 0 }}>
              <dt className="t2">{t("org.plan")}</dt>
              <dd style={{ margin: 0 }}>{billing.limits.planId ?? t("org.noPlan")}</dd>
              <dt className="t2">{t("org.billingStatus")}</dt>
              <dd style={{ margin: 0 }}>{t(`org.bs_${billing.limits.billingStatus}` as TKey)}</dd>
              <dt className="t2">{t("org.shops")}</dt>
              <dd className="num" style={{ margin: 0 }}>{t("org.usage", { used: billing.usage.shops, max: billing.limits.maxShops })}</dd>
              <dt className="t2">{t("org.regions")}</dt>
              <dd className="num" style={{ margin: 0 }}>{t("org.usage", { used: billing.usage.regions, max: billing.limits.maxRegions })}</dd>
              <dt className="t2">{t("org.staff")}</dt>
              <dd className="num" style={{ margin: 0 }}>{billing.limits.maxStaff === null ? `${billing.usage.staff} (${t("org.unlimited")})` : t("org.usage", { used: billing.usage.staff, max: billing.limits.maxStaff })}</dd>
            </dl>
          </section>
        ) : null}

        {audit.length ? (
          <section aria-labelledby="org-audit" className="stack-sm">
            <h2 className="sec" id="org-audit">
              {t("org.audit")}
            </h2>
            <ul className="list" style={{ listStyle: "none", padding: 0, margin: 0 }}>
              {audit.slice(0, 20).map((a) => (
                <li key={a.id} className="row static">
                  <div className="grow" style={{ minWidth: 0 }}>
                    <div className="t2" style={{ color: "var(--ink)" }}>
                      <bdi dir="ltr">{a.action}</bdi>
                      {a.shopId ? ` · ${shopName.get(a.shopId) ?? ""}` : ""}
                    </div>
                    <div className="cap">{`${a.actor ?? "—"} · ${formatWhen(a.at, locale, new Date())}`}</div>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    </div>
  );
}
