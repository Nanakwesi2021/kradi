import { getDb } from "@/server/db/client";
import { adminPage, plain } from "@/server/admin/page";
import { notificationOperations } from "@/server/admin/ops";
import { pageTitle } from "@/server/page";
import type { TKey } from "@/i18n/translate";
import { AdminForbidden } from "@/features/admin/Forbidden";
import { AdminAction } from "@/features/admin/AdminAction";
import { AdminTable, FilterForm, Kpi, Pager, Pill } from "@/features/admin/ui";
import { Ref, When, statusTone } from "@/features/admin/format";

export const generateMetadata = pageTitle("titles.admin");
export const dynamic = "force-dynamic";

/** Notification operations (§35–36). Retry is bounded and refused for opted-out people or unconfigured channels. */
export default async function Notifications({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { allowed, t, actor, can } = await adminPage("notification.view");
  if (!allowed || !actor) return <AdminForbidden t={t} />;
  const sp = plain(await searchParams);
  const r = await notificationOperations(await getDb(), actor, sp);
  const all = { value: "", label: t("admin.all") };
  return (
    <>
      <h1 className="h1">{t("admin.navNotifications")}</h1>
      <p className="cap" style={{ margin: 0 }}>
        {t("admin.configuredChannels")}: <Ref>{r.configuredChannels.join(", ") || t("admin.hs_NOT_CONFIGURED")}</Ref>
      </p>
      <div className="adm-grid">
        {(["queued", "processing", "sent", "delivered", "failed", "retrying", "skipped"] as const).map((k) => (
          <Kpi key={k} label={t(`admin.ns_${k}` as TKey)} value={r.counts[k]} tone={k === "failed" && r.counts[k] ? "err" : undefined} href={`/admin/notifications?status=${k}`} />
        ))}
      </div>
      <FilterForm
        label={t("admin.filters")}
        submit={t("admin.filter")}
        reset={t("admin.reset")}
        resetHref="/admin/notifications"
        fields={[
          { name: "status", label: t("admin.status"), type: "select", value: sp.status, options: [all, ...["queued", "processing", "sent", "delivered", "failed", "retrying", "skipped"].map((v) => ({ value: v, label: t(`admin.ns_${v}` as TKey) }))] },
          { name: "channel", label: t("admin.channel"), type: "select", value: sp.channel, options: [all, ...["sms", "whatsapp", "email", "push"].map((v) => ({ value: v, label: t(`admin.ch_${v}` as TKey) }))] },
          { name: "template", label: t("admin.type"), type: "text", value: sp.template },
          { name: "shopId", label: t("admin.shopId"), type: "text", value: sp.shopId },
          { name: "from", label: t("admin.from"), type: "date", value: sp.from },
          { name: "to", label: t("admin.to"), type: "date", value: sp.to },
        ]}
      />
      <AdminTable
        caption={t("admin.navNotifications")}
        rows={r.items}
        rowKey={(n) => n.id}
        empty={t("admin.emptyList")}
        columns={[
          { key: "t", label: t("admin.type"), cell: (n) => <Ref>{n.template}</Ref> },
          { key: "c", label: t("admin.channel"), cell: (n) => t(`admin.ch_${n.channel}` as TKey) },
          { key: "to", label: t("admin.recipient"), cell: (n) => <bdi dir="ltr">{n.recipientPhone}</bdi> },
          { key: "s", label: t("admin.status"), cell: (n) => <Pill tone={statusTone(n.status)}>{t(`admin.ns_${n.status}` as TKey)}</Pill> },
          { key: "a", label: t("admin.attempts"), end: true, cell: (n) => n.attempts },
          { key: "e", label: t("admin.lastError"), cell: (n) => <Ref>{n.lastError ?? "—"}</Ref> },
          { key: "d", label: t("admin.date"), cell: (n) => <When at={n.createdAt} tz={r.timezone} /> },
          {
            key: "x",
            label: t("admin.actions"),
            cell: (n) => (can!("notification.retry") && n.retryable ? <AdminAction label={t("admin.retry")} title={t("admin.retryNotificationTitle")} consequence={t("admin.retryNotificationEffect")} path={`/api/admin/notifications/${n.id}/retry`} done={t("admin.done")} /> : "—"),
          },
        ]}
      />
      <Pager next={r.next} params={sp} path="/admin/notifications" label={t("admin.nextPage")} />
    </>
  );
}
