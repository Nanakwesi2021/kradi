import { getDb } from "@/server/db/client";
import { adminPage, plain } from "@/server/admin/page";
import { SECURITY_ACTIONS, securityEvents } from "@/server/admin/ops";
import { pageTitle } from "@/server/page";
import type { TKey } from "@/i18n/translate";
import { AdminForbidden } from "@/features/admin/Forbidden";
import { AdminTable, FilterForm, Pager, Section } from "@/features/admin/ui";
import { Ref, When } from "@/features/admin/format";

export const generateMetadata = pageTitle("titles.admin");
export const dynamic = "force-dynamic";

/** Security operations (§26): failed logins, authorization failures, role and status changes, webhook failures, abuse, session anomalies. */
export default async function Security({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { allowed, t, actor } = await adminPage("security.view");
  if (!allowed || !actor) return <AdminForbidden t={t} />;
  const sp = plain(await searchParams);
  const r = await securityEvents(await getDb(), actor, sp);
  const cats = [...new Set(Object.values(SECURITY_ACTIONS))];
  return (
    <>
      <h1 className="h1">{t("admin.navSecurity")}</h1>
      <FilterForm
        label={t("admin.filters")}
        submit={t("admin.filter")}
        reset={t("admin.reset")}
        resetHref="/admin/security"
        fields={[
          { name: "category", label: t("admin.category"), type: "select", value: sp.category, options: [{ value: "", label: t("admin.all") }, ...cats.map((c) => ({ value: c, label: t(`admin.sec_${c}` as TKey) }))] },
          { name: "from", label: t("admin.from"), type: "date", value: sp.from },
          { name: "to", label: t("admin.to"), type: "date", value: sp.to },
        ]}
      />
      <div className="adm-two">
        <Section title={t("admin.rateLimitHits")} id="rl">
          <AdminTable caption={t("admin.rateLimitHits")} rows={r.rateLimitHits} rowKey={(x) => x.bucket} empty={t("admin.emptyList")} columns={[{ key: "b", label: t("admin.bucket"), cell: (x) => <Ref>{x.bucket}</Ref> }, { key: "h", label: t("admin.count"), end: true, cell: (x) => x.hits }]} />
        </Section>
        <Section title={t("admin.sessionAnomalies")} id="sa">
          <AdminTable
            caption={t("admin.sessionAnomalies")}
            rows={r.sessionAnomalies}
            rowKey={(x) => x.userId}
            empty={t("admin.emptyList")}
            columns={[
              { key: "n", label: t("admin.who"), cell: (x) => x.name ?? "—" },
              { key: "i", label: t("admin.addresses"), end: true, cell: (x) => x.ips },
              { key: "s", label: t("admin.sessions"), end: true, cell: (x) => x.sessions },
            ]}
          />
        </Section>
      </div>
      <Section title={t("admin.securityEvents")} id="ev">
        <AdminTable
          caption={t("admin.securityEvents")}
          rows={r.items}
          rowKey={(e) => e.id}
          empty={t("admin.emptyList")}
          columns={[
            { key: "d", label: t("admin.date"), cell: (e) => <When at={e.createdAt} tz={r.timezone} /> },
            { key: "c", label: t("admin.category"), cell: (e) => t(`admin.sec_${e.category}` as TKey) },
            { key: "a", label: t("admin.action"), cell: (e) => <Ref>{e.action}</Ref> },
            { key: "w", label: t("admin.who"), cell: (e) => e.actorName ?? "—" },
            { key: "t", label: t("admin.target"), cell: (e) => <Ref>{`${e.entityType}${e.entityId ? `:${e.entityId.slice(0, 12)}` : ""}`}</Ref> },
          ]}
        />
        <Pager next={r.next} params={sp} path="/admin/security" label={t("admin.nextPage")} />
      </Section>
    </>
  );
}
