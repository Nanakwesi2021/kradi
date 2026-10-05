import Link from "next/link";
import { notFound } from "next/navigation";
import { getDb } from "@/server/db/client";
import { adminPage } from "@/server/admin/page";
import { merchantDetail } from "@/server/admin/merchants";
import { getSetting } from "@/server/admin/settings";
import { AppError } from "@/server/errors";
import { pageTitle } from "@/server/page";
import { merchantBilling } from "@/server/admin/billing";
import type { TKey } from "@/i18n/translate";
import { AdminForbidden } from "@/features/admin/Forbidden";
import { AdminAction } from "@/features/admin/AdminAction";
import { AdminTable, Dl, Kpi, Notice, Pill, Section } from "@/features/admin/ui";
import { Mad, Ref, When, statusTone } from "@/features/admin/format";

export const generateMetadata = pageTitle("titles.admin");
export const dynamic = "force-dynamic";

/** Merchant profile (§11) with status actions (§13, §15). No financial editing exists here. */
export default async function MerchantPage({ params }: { params: Promise<{ id: string }> }) {
  const { allowed, t, locale, actor, can } = await adminPage("merchant.view");
  if (!allowed || !actor) return <AdminForbidden t={t} />;
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const db = await getDb();
  const d = await merchantDetail(db, actor, id).catch((e) => {
    if (e instanceof AppError && e.code === "NOT_FOUND") notFound();
    throw e;
  });
  const tz = await getSetting(db, "reporting_timezone");
  const m = d.merchant;
  const billing = await merchantBilling(db, actor, id).catch(() => null);
  return (
    <>
      <div className="adm-section-head">
        <h1 className="h1">{m.businessName}</h1>
        <Pill tone={statusTone(m.status)}>{t(`admin.ms_${m.status}` as TKey)}</Pill>
      </div>
      {m.status !== "active" && m.statusReason ? <Notice tone="warn">{t("admin.statusReasonIs", { reason: m.statusReason })}</Notice> : null}
      <Section
        title={t("admin.statusActions")}
        id="actions"
        actions={d.allowedTransitions.map((to) => (
          <AdminAction
            key={to}
            label={t(`admin.toStatus_${to}` as TKey)}
            title={t("admin.changeStatusTitle", { name: m.businessName, status: t(`admin.ms_${to}` as TKey) })}
            consequence={t(`admin.effect_${to}` as TKey)}
            path={`/api/admin/merchants/${m.id}/status`}
            body={{ status: to }}
            confirm
            danger={to !== "active"}
            done={t("admin.done")}
          />
        ))}
      >
        {!d.allowedTransitions.length ? <p className="cap">{t("admin.noActionsForRole")}</p> : null}
      </Section>
      <div className="adm-two">
        <Section title={t("admin.merchantInfo")} id="info">
          <Dl
            items={[
              [t("admin.reference"), <Ref key="r">{m.reference}</Ref>],
              [t("admin.owner"), <>{m.ownerName ?? "—"} <bdi dir="ltr">{m.ownerPhone}</bdi></>],
              [t("admin.created"), <When key="c" at={m.createdAt} tz={tz} />],
              [t("admin.statusChanged"), <When key="s" at={m.statusChangedAt} tz={tz} />],
              [t("admin.subscription"), t("admin.notApplicable")],
            ]}
          />
        </Section>
        <Section title={t("admin.activity30")} id="fig">
          <div className="adm-grid">
            <Kpi label={t("admin.customers")} value={d.figures.customers} />
            <Kpi label={t("admin.kpiOutstanding")} value={<Mad minor={d.figures.outstandingMinor} locale={locale} />} />
            <Kpi label={t("admin.transactions30")} value={d.figures.tx30} />
            <Kpi label={t("admin.credit30")} value={<Mad minor={d.figures.credit30Minor} locale={locale} />} />
            <Kpi label={t("admin.payments30")} value={<Mad minor={d.figures.payment30Minor} locale={locale} />} />
            <Kpi label={t("admin.onlinePayments")} value={`${d.onlinePayments.succeeded}/${d.onlinePayments.total}`} hint={d.onlinePayments.review ? t("admin.kpiNeedsReview") : undefined} />
          </div>
        </Section>
      </div>
      {billing ? (
        <Section
          title={t("adminBilling.title")}
          id="billing"
          actions={
            can!("billing.manage") && billing.plans.length ? (
              <AdminAction
                label={t("adminBilling.change")}
                title={t("adminBilling.change")}
                consequence={t("adminBilling.changeConsequence")}
                path={`/api/admin/merchants/${id}/subscription`}
                method="PUT"
                fields={[
                  { name: "planId", label: t("adminBilling.plan"), type: "select", initial: billing.limits.planId ?? billing.plans[0]!.id, options: billing.plans.filter((p) => p.isActive).map((p) => ({ value: p.id, label: `${p.name} (${p.id})` })) },
                  { name: "status", label: t("adminBilling.status"), type: "select", initial: billing.limits.billingStatus === "none" ? "active" : billing.limits.billingStatus, options: ["trialing", "active", "past_due", "cancelled", "paused"].map((v) => ({ value: v, label: t(`org.bs_${v}` as TKey) })) },
                ]}
                done={t("admin.done")}
              />
            ) : null
          }
        >
          <Dl
            items={[
              [t("adminBilling.plan"), billing.limits.planId ?? t("adminBilling.none")],
              [t("adminBilling.status"), t(`org.bs_${billing.limits.billingStatus}` as TKey)],
              [t("adminBilling.limits"), `shops ${billing.limits.maxShops} · regions ${billing.limits.maxRegions} · staff ${billing.limits.maxStaff ?? "—"}`],
              [t("adminBilling.usage"), `shops ${billing.usage.shops} · regions ${billing.usage.regions} · staff ${billing.usage.staff}`],
            ]}
          />
          {!billing.plans.length ? <Notice tone="neutral">{t("adminBilling.noPlans")}</Notice> : null}
        </Section>
      ) : null}
      <Section title={t("admin.shops")} id="shops">
        <AdminTable
          caption={t("admin.shops")}
          rows={d.shops}
          rowKey={(s) => s.id}
          empty={t("admin.emptyList")}
          columns={[
            { key: "n", label: t("admin.shop"), cell: (s) => (can!("shop.view") ? <Link href={`/admin/shops/${s.id}`}>{s.name}</Link> : s.name) },
            { key: "s", label: t("admin.status"), cell: (s) => <Pill tone={statusTone(s.status)}>{t(`admin.ss_${s.status}` as TKey)}</Pill> },
            { key: "tz", label: t("admin.timezone"), cell: (s) => <bdi dir="ltr">{s.timezone}</bdi> },
          ]}
        />
      </Section>
      <Section title={t("admin.staff")} id="staff">
        <AdminTable
          caption={t("admin.staff")}
          rows={d.staff}
          rowKey={(s) => s.id}
          empty={t("admin.emptyList")}
          columns={[
            { key: "n", label: t("admin.name"), cell: (s) => <>{s.name} <bdi dir="ltr" className="cap">{s.phone}</bdi></> },
            { key: "r", label: t("admin.role"), cell: (s) => t(`admin.staffRole_${s.role}` as TKey) },
            { key: "s", label: t("admin.status"), cell: (s) => <Pill tone={statusTone(s.status)}>{t(`admin.ss_${s.status}` as TKey)}</Pill> },
            { key: "l", label: t("admin.lastLogin"), cell: (s) => <When at={s.lastLoginAt} tz={tz} /> },
            { key: "a", label: t("admin.lastActivity"), cell: (s) => <When at={s.lastActivityAt} tz={tz} /> },
            {
              key: "x",
              label: t("admin.actions"),
              cell: (s) =>
                can!("staff.manage") && s.role !== "owner" && s.status !== "closed" ? (
                  <AdminAction
                    label={s.status === "active" ? t("admin.disableStaff") : t("admin.enableStaff")}
                    title={s.status === "active" ? t("admin.disableStaffTitle", { name: s.name }) : t("admin.enableStaffTitle", { name: s.name })}
                    consequence={s.status === "active" ? t("admin.disableStaffEffect") : t("admin.enableStaffEffect")}
                    path={`/api/admin/staff/${s.id}/status`}
                    body={{ status: s.status === "active" ? "suspended" : "active" }}
                    confirm
                    danger={s.status === "active"}
                    done={t("admin.done")}
                  />
                ) : (
                  "—"
                ),
            },
          ]}
        />
      </Section>
      <Section title={t("admin.recentActivity")} id="recent">
        <AdminTable
          caption={t("admin.recentActivity")}
          rows={d.recent}
          rowKey={(r) => r.id}
          empty={t("admin.emptyList")}
          columns={[
            { key: "ref", label: t("admin.reference"), cell: (r) => (can!("transaction.view") ? <Link href={`/admin/transactions/${r.id}`}><Ref>{r.reference}</Ref></Link> : <Ref>{r.reference}</Ref>) },
            { key: "type", label: t("admin.type"), cell: (r) => t(`admin.tx_${r.type}` as TKey) },
            { key: "amt", label: t("admin.amount"), end: true, cell: (r) => <Mad minor={r.amountMinor} locale={locale} /> },
            { key: "at", label: t("admin.date"), cell: (r) => <When at={r.createdAt} tz={tz} /> },
          ]}
        />
      </Section>
      <Section title={t("admin.statusHistory")} id="hist">
        <AdminTable
          caption={t("admin.statusHistory")}
          rows={d.statusHistory}
          rowKey={(h) => String(h.createdAt)}
          empty={t("admin.emptyList")}
          columns={[
            { key: "at", label: t("admin.date"), cell: (h) => <When at={h.createdAt} tz={tz} /> },
            { key: "ch", label: t("admin.change"), cell: (h) => { const md = h.metadata as { from: string; to: string }; return `${t(`admin.ms_${md.from}` as TKey)} → ${t(`admin.ms_${md.to}` as TKey)}`; } },
            { key: "why", label: t("admin.reason"), cell: (h) => (h.metadata as { reason?: string }).reason ?? "—" },
            { key: "role", label: t("admin.role"), cell: (h) => t(`admin.role_${(h.metadata as { role: string }).role}` as TKey) },
          ]}
        />
      </Section>
      {d.security ? (
        <Section title={t("admin.securityEvents")} id="sec">
          <AdminTable
            caption={t("admin.securityEvents")}
            rows={d.security}
            rowKey={(e) => `${e.action}-${String(e.createdAt)}`}
            empty={t("admin.emptyList")}
            columns={[
              { key: "at", label: t("admin.date"), cell: (e) => <When at={e.createdAt} tz={tz} /> },
              { key: "a", label: t("admin.action"), cell: (e) => <Ref>{e.action}</Ref> },
            ]}
          />
        </Section>
      ) : null}
    </>
  );
}
