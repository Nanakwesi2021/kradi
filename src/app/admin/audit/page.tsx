import { getDb } from "@/server/db/client";
import { adminPage, plain } from "@/server/admin/page";
import { searchAudit } from "@/server/admin/ops";
import { ADMIN_ROLES } from "@/server/admin/rbac";
import { pageTitle } from "@/server/page";
import type { TKey } from "@/i18n/translate";
import { AdminForbidden } from "@/features/admin/Forbidden";
import { AdminTable, FilterForm, Notice, Pager } from "@/features/admin/ui";
import { Ref, When } from "@/features/admin/format";

export const generateMetadata = pageTitle("titles.admin");
export const dynamic = "force-dynamic";

/** Audit viewer (§24–25): read only — there is no edit, delete or clear, here or in the API. */
export default async function Audit({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { allowed, t, actor } = await adminPage("audit.view");
  if (!allowed || !actor) return <AdminForbidden t={t} />;
  const sp = plain(await searchParams);
  const r = await searchAudit(await getDb(), actor, sp);
  return (
    <>
      <h1 className="h1">{t("admin.navAudit")}</h1>
      <Notice tone="neutral">{t("admin.auditReadOnly")}</Notice>
      <FilterForm
        label={t("admin.filters")}
        submit={t("admin.search")}
        reset={t("admin.reset")}
        resetHref="/admin/audit"
        fields={[
          { name: "action", label: t("admin.action"), type: "text", value: sp.action, placeholder: "admin." },
          { name: "actorPhone", label: t("admin.actorPhone"), type: "text", value: sp.actorPhone },
          { name: "actorUserId", label: t("admin.actorId"), type: "text", value: sp.actorUserId },
          { name: "role", label: t("admin.role"), type: "select", value: sp.role, options: [{ value: "", label: t("admin.all") }, ...ADMIN_ROLES.map((x) => ({ value: x, label: t(`admin.role_${x}` as TKey) }))] },
          { name: "shopId", label: t("admin.shopId"), type: "text", value: sp.shopId },
          { name: "entityId", label: t("admin.entityId"), type: "text", value: sp.entityId },
          { name: "requestId", label: t("admin.requestId"), type: "text", value: sp.requestId },
          { name: "from", label: t("admin.from"), type: "date", value: sp.from },
          { name: "to", label: t("admin.to"), type: "date", value: sp.to },
        ]}
      />
      <AdminTable
        caption={t("admin.navAudit")}
        rows={r.items}
        rowKey={(a) => a.id}
        empty={t("admin.emptyList")}
        columns={[
          { key: "d", label: t("admin.date"), cell: (a) => <When at={a.createdAt} tz={r.timezone} /> },
          { key: "w", label: t("admin.who"), cell: (a) => <>{a.actorName ?? "—"} <bdi dir="ltr" className="cap">{a.actorPhone ?? ""}</bdi></> },
          { key: "a", label: t("admin.action"), cell: (a) => <Ref>{a.action}</Ref> },
          { key: "e", label: t("admin.target"), cell: (a) => <Ref>{`${a.entityType}${a.entityId ? `:${a.entityId.slice(0, 12)}` : ""}`}</Ref> },
          { key: "r", label: t("admin.reason"), cell: (a) => a.reason ?? "—" },
          { key: "res", label: t("admin.result"), cell: (a) => (a.result ? t(`admin.res_${a.result}` as TKey) : "—") },
          { key: "q", label: t("admin.requestId"), cell: (a) => <Ref>{a.requestId?.slice(0, 8) ?? "—"}</Ref> },
        ]}
      />
      <Pager next={r.next} params={sp} path="/admin/audit" label={t("admin.nextPage")} />
    </>
  );
}
