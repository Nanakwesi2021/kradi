import Link from "next/link";
import { notFound } from "next/navigation";
import { getDb } from "@/server/db/client";
import { adminPage } from "@/server/admin/page";
import { shopDetail } from "@/server/admin/shops";
import { getSetting } from "@/server/admin/settings";
import { AppError } from "@/server/errors";
import { pageTitle } from "@/server/page";
import type { TKey } from "@/i18n/translate";
import { AdminForbidden } from "@/features/admin/Forbidden";
import { AdminAction } from "@/features/admin/AdminAction";
import { AdminTable, Dl, Kpi, Pill, Section } from "@/features/admin/ui";
import { Mad, Ref, When, statusTone } from "@/features/admin/format";

export const generateMetadata = pageTitle("titles.admin");
export const dynamic = "force-dynamic";

/** Shop (§16): status and the two operational settings an admin may change. Never customer money. */
export default async function ShopPage({ params }: { params: Promise<{ id: string }> }) {
  const { allowed, t, locale, actor, can } = await adminPage("shop.view");
  if (!allowed || !actor) return <AdminForbidden t={t} />;
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const db = await getDb();
  const d = await shopDetail(db, actor, id).catch((e) => {
    if (e instanceof AppError && e.code === "NOT_FOUND") notFound();
    throw e;
  });
  const tz = await getSetting(db, "reporting_timezone");
  const s = d.shop;
  return (
    <>
      <div className="adm-section-head">
        <h1 className="h1">{s.name}</h1>
        <Pill tone={statusTone(s.status)}>{t(`admin.ss_${s.status}` as TKey)}</Pill>
      </div>
      <p className="cap" style={{ margin: 0 }}>
        <Link href={`/admin/merchants/${d.merchant.id}`}>
          <Ref>{d.merchant.reference}</Ref> · {d.merchant.name}
        </Link>{" "}
        · {t(`admin.ms_${d.merchant.status}` as TKey)}
      </p>
      <Section
        title={t("admin.statusActions")}
        id="actions"
        actions={
          <>
            {can!("shop.suspend") && s.status !== "closed" ? (
              <AdminAction
                label={s.status === "active" ? t("admin.suspendShop") : t("admin.reactivateShop")}
                title={s.status === "active" ? t("admin.suspendShop") : t("admin.reactivateShop")}
                consequence={s.status === "active" ? t("admin.suspendShopEffect") : t("admin.reactivateShopEffect")}
                path={`/api/admin/shops/${s.id}/status`}
                body={{ status: s.status === "active" ? "suspended" : "active" }}
                confirm
                danger={s.status === "active"}
                done={t("admin.done")}
              />
            ) : null}
            {can!("shop.update") ? (
              <AdminAction
                label={t("admin.editShop")}
                title={t("admin.editShop")}
                consequence={t("admin.editShopEffect")}
                path={`/api/admin/shops/${s.id}`}
                method="PATCH"
                fields={[
                  { name: "notifyCustomers", label: t("admin.notifyCustomers"), type: "checkbox", initial: String(s.notifyCustomers) },
                  { name: "maxTransactionMinor", label: t("admin.maxTransaction"), type: "amount" },
                ]}
                done={t("admin.done")}
              />
            ) : null}
          </>
        }
      >
        <Dl
          items={[
            [t("admin.timezone"), <bdi key="tz" dir="ltr">{s.timezone}</bdi>],
            [t("admin.area"), s.area ?? "—"],
            [t("admin.notifyCustomers"), s.notifyCustomers ? t("admin.yes") : t("admin.no")],
            [t("admin.maxTransaction"), <Mad key="m" minor={s.maxTransactionMinor} locale={locale} />],
            [t("admin.defaultLimit"), s.defaultCreditLimitMinor === null ? t("common.unlimited") : <Mad key="l" minor={s.defaultCreditLimitMinor} locale={locale} />],
            [t("admin.created"), <When key="c" at={s.createdAt} tz={tz} />],
          ]}
        />
      </Section>
      <div className="adm-grid">
        <Kpi label={t("admin.customers")} value={d.counts.customers} />
        <Kpi label={t("admin.kpiActiveCustomers")} value={d.counts.activeCustomers30} />
        <Kpi label={t("admin.kpiOutstanding")} value={<Mad minor={d.counts.outstandingMinor} locale={locale} />} />
      </div>
      <Section title={t("admin.staff")} id="staff">
        <AdminTable
          caption={t("admin.staff")}
          rows={d.staff}
          rowKey={(x) => x.id}
          empty={t("admin.emptyList")}
          columns={[
            { key: "n", label: t("admin.name"), cell: (x) => <>{x.name} <bdi dir="ltr" className="cap">{x.phone}</bdi></> },
            { key: "r", label: t("admin.role"), cell: (x) => t(`admin.staffRole_${x.role}` as TKey) },
            { key: "s", label: t("admin.status"), cell: (x) => <Pill tone={statusTone(x.status)}>{t(`admin.ss_${x.status}` as TKey)}</Pill> },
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
            { key: "ref", label: t("admin.reference"), cell: (r) => <Link href={`/admin/transactions/${r.id}`}><Ref>{r.reference}</Ref></Link> },
            { key: "type", label: t("admin.type"), cell: (r) => t(`admin.tx_${r.type}` as TKey) },
            { key: "amt", label: t("admin.amount"), end: true, cell: (r) => <Mad minor={r.amountMinor} locale={locale} /> },
            { key: "at", label: t("admin.date"), cell: (r) => <When at={r.createdAt} tz={tz} /> },
          ]}
        />
      </Section>
    </>
  );
}
