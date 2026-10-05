import { getDb } from "@/server/db/client";
import { adminPage, plain } from "@/server/admin/page";
import { listSyncOperations, pendingDevices } from "@/server/admin/sync";
import { getSetting } from "@/server/admin/settings";
import { pageTitle } from "@/server/page";
import type { TKey } from "@/i18n/translate";
import { AdminForbidden } from "@/features/admin/Forbidden";
import { AdminAction } from "@/features/admin/AdminAction";
import { AdminTable, FilterForm, Pager, Pill, Section } from "@/features/admin/ui";
import { Ref, When, statusTone } from "@/features/admin/format";

export const generateMetadata = pageTitle("titles.admin");
export const dynamic = "force-dynamic";

/** Sync operations (§31–32): what devices still hold (reported), what was refused, operator retry with the same key. */
export default async function SyncAdmin({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { allowed, t, actor, can } = await adminPage("sync.view");
  if (!allowed || !actor) return <AdminForbidden t={t} />;
  const sp = plain(await searchParams);
  const db = await getDb();
  const [ops, pending, tz] = await Promise.all([listSyncOperations(db, actor, { ...sp, status: sp.status ?? "rejected" }), pendingDevices(db, actor), getSetting(db, "reporting_timezone")]);
  return (
    <>
      <h1 className="h1">{t("admin.navSync")}</h1>
      <Section title={t("admin.pendingOnDevices")} id="pending">
        <AdminTable
          caption={t("admin.pendingOnDevices")}
          rows={pending}
          rowKey={(d) => `${d.deviceId}-${d.shopId}`}
          empty={t("admin.noPending")}
          columns={[
            { key: "dev", label: t("admin.device"), cell: (d) => <Ref>{d.deviceId}</Ref> },
            { key: "s", label: t("admin.shop"), cell: (d) => `${d.shopName} · ${d.userName ?? "—"}` },
            { key: "q", label: t("admin.waiting"), end: true, cell: (d) => d.queueSize },
            { key: "o", label: t("admin.oldestPending"), cell: (d) => <When at={d.oldestPendingAt} tz={tz} /> },
            { key: "v", label: t("admin.version"), cell: (d) => <Ref>{`${d.appVersion ?? "—"} / v${d.protocolVersion}`}</Ref> },
            { key: "l", label: t("admin.lastSync"), cell: (d) => <When at={d.lastSyncAt} tz={tz} /> },
          ]}
        />
      </Section>
      <Section title={t("admin.receivedOperations")} id="ops">
        <FilterForm
          label={t("admin.filters")}
          submit={t("admin.filter")}
          reset={t("admin.reset")}
          resetHref="/admin/sync"
          fields={[
            { name: "status", label: t("admin.status"), type: "select", value: sp.status ?? "rejected", options: [{ value: "rejected", label: t("admin.sync_rejected") }, { value: "applied", label: t("admin.sync_applied") }] },
            { name: "kind", label: t("admin.type"), type: "select", value: sp.kind, options: [{ value: "", label: t("admin.all") }, ...["createCustomer", "credit", "payment", "cashSale", "reversal"].map((v) => ({ value: v, label: t(`admin.sk_${v}` as TKey) }))] },
            { name: "operationId", label: t("admin.operationId"), type: "text", value: sp.operationId },
            { name: "deviceId", label: t("admin.device"), type: "text", value: sp.deviceId },
            { name: "merchantId", label: t("admin.merchantId"), type: "text", value: sp.merchantId },
          ]}
        />
        <AdminTable
          caption={t("admin.receivedOperations")}
          rows={ops.items}
          rowKey={(o) => o.id}
          empty={t("admin.emptyList")}
          columns={[
            { key: "id", label: t("admin.operationId"), cell: (o) => <Ref>{o.operationId.slice(0, 8)}</Ref> },
            { key: "k", label: t("admin.type"), cell: (o) => t(`admin.sk_${o.kind}` as TKey) },
            { key: "s", label: t("admin.status"), cell: (o) => <Pill tone={statusTone(o.status)}>{t(`admin.sync_${o.status}` as TKey)}</Pill> },
            { key: "e", label: t("admin.reason"), cell: (o) => <Ref>{o.errorCode ?? "—"}</Ref> },
            { key: "sh", label: t("admin.shop"), cell: (o) => `${o.shopName} · ${o.userName ?? "—"}` },
            { key: "r", label: t("admin.retries"), end: true, cell: (o) => `${o.receiveCount - 1} / ${o.adminRetries}` },
            { key: "d", label: t("admin.recordedOnDevice"), cell: (o) => <When at={o.clientRecordedAt} tz={tz} /> },
            {
              key: "x",
              label: t("admin.actions"),
              cell: (o) => (can!("sync.retry") && o.retryable ? <AdminAction label={t("admin.retry")} title={t("admin.retrySyncTitle")} consequence={t("admin.retrySyncEffect")} path={`/api/admin/sync/${o.id}/retry`} confirm done={t("admin.done")} /> : "—"),
            },
          ]}
        />
        <Pager next={ops.next} params={sp} path="/admin/sync" label={t("admin.nextPage")} />
      </Section>
    </>
  );
}
