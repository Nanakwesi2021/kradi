import { getDb } from "@/server/db/client";
import { adminPage } from "@/server/admin/page";
import { listAdmins } from "@/server/admin/admins";
import { ADMIN_ROLES } from "@/server/admin/rbac";
import { getSetting } from "@/server/admin/settings";
import { pageTitle } from "@/server/page";
import type { TKey } from "@/i18n/translate";
import { AdminForbidden } from "@/features/admin/Forbidden";
import { AdminAction } from "@/features/admin/AdminAction";
import { AdminTable, Notice, Pill, Section } from "@/features/admin/ui";
import { Ref, When, statusTone } from "@/features/admin/format";

export const generateMetadata = pageTitle("titles.admin");
export const dynamic = "force-dynamic";

/** Platform administrators and their roles (§4–5). Only the owner appoints; nobody changes their own role. */
export default async function Admins() {
  const { allowed, t, actor, can } = await adminPage("admin.view");
  if (!allowed || !actor) return <AdminForbidden t={t} />;
  const db = await getDb();
  const [r, tz] = await Promise.all([listAdmins(db, actor), getSetting(db, "reporting_timezone")]);
  return (
    <>
      <Section
        title={t("admin.navAdmins")}
        id="admins"
        actions={
          can!("admin.manage") ? (
            <AdminAction
              label={t("admin.grantRole")}
              title={t("admin.grantRole")}
              consequence={t("admin.grantRoleEffect")}
              path="/api/admin/admins"
              size="md"
              fields={[
                { name: "phone", label: t("admin.phone"), type: "phone", required: true },
                { name: "role", label: t("admin.role"), type: "select", initial: "support_admin", options: ADMIN_ROLES.map((x) => ({ value: x, label: t(`admin.role_${x}` as TKey) })) },
              ]}
              confirm
              danger
              done={t("admin.done")}
            />
          ) : null
        }
      >
        <Notice tone="neutral">{t("admin.adminsNote")}</Notice>
        <AdminTable
          caption={t("admin.navAdmins")}
          rows={r.items}
          rowKey={(a) => a.id}
          empty={t("admin.emptyList")}
          columns={[
            { key: "n", label: t("admin.name"), cell: (a) => <>{a.name ?? "—"} <bdi dir="ltr" className="cap">{a.phone}</bdi></> },
            { key: "r", label: t("admin.role"), cell: (a) => t(`admin.role_${a.role}` as TKey) },
            { key: "s", label: t("admin.status"), cell: (a) => <Pill tone={statusTone(a.status === "active" ? "active" : "expired")}>{t(`admin.as_${a.status}` as TKey)}</Pill> },
            { key: "g", label: t("admin.granted"), cell: (a) => <When at={a.grantedAt} tz={tz} /> },
            { key: "l", label: t("admin.lastLogin"), cell: (a) => <When at={a.lastLoginAt} tz={tz} /> },
            { key: "se", label: t("admin.sessions"), end: true, cell: (a) => a.activeSessions },
            {
              key: "x",
              label: t("admin.actions"),
              cell: (a) =>
                can!("admin.manage") && a.status === "active" && a.userId !== actor.userId ? (
                  <AdminAction label={t("admin.revokeRole")} title={t("admin.revokeRole")} consequence={t("admin.revokeRoleEffect")} path={`/api/admin/admins/${a.id}/revoke`} confirm danger done={t("admin.done")} />
                ) : (
                  "—"
                ),
            },
          ]}
        />
      </Section>
      <Section title={t("admin.rolesAndPermissions")} id="roles">
        <AdminTable
          caption={t("admin.rolesAndPermissions")}
          rows={r.roles}
          rowKey={(x) => x.role}
          empty={t("admin.emptyList")}
          columns={[
            { key: "r", label: t("admin.role"), cell: (x) => <><strong>{t(`admin.role_${x.role}` as TKey)}</strong><div className="cap">{t(`admin.roledesc_${x.role}` as TKey)}</div></> },
            { key: "p", label: t("admin.permissionsTechnical"), cell: (x) => <Ref>{x.permissions.join(" · ")}</Ref> },
          ]}
        />
      </Section>
    </>
  );
}
