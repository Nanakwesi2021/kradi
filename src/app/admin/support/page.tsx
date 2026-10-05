import Link from "next/link";
import { getDb } from "@/server/db/client";
import { adminPage, plain } from "@/server/admin/page";
import { CASE_CATEGORIES, CASE_PRIORITIES, CASE_STATUSES, listCases } from "@/server/admin/support";
import { getSetting } from "@/server/admin/settings";
import { pageTitle } from "@/server/page";
import type { TKey } from "@/i18n/translate";
import { AdminForbidden } from "@/features/admin/Forbidden";
import { AdminAction } from "@/features/admin/AdminAction";
import { AdminTable, FilterForm, Notice, Pager, Pill, Section } from "@/features/admin/ui";
import { Ref, When, statusTone } from "@/features/admin/format";

export const generateMetadata = pageTitle("titles.admin");
export const dynamic = "force-dynamic";

/** Support cases (§27–29). */
export default async function Support({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { allowed, t, actor, can } = await adminPage("support.view");
  if (!allowed || !actor) return <AdminForbidden t={t} />;
  const sp = plain(await searchParams);
  const db = await getDb();
  const [r, tz] = await Promise.all([listCases(db, actor, { status: sp.status ?? "active", priority: sp.priority, mine: sp.mine === "1", cursor: sp.cursor }), getSetting(db, "reporting_timezone")]);
  return (
    <>
      <Section
        title={t("admin.navSupport")}
        id="cases"
        actions={
          can!("support.manage") ? (
            <AdminAction
              label={t("admin.newCase")}
              title={t("admin.newCase")}
              path="/api/admin/support"
              reason={false}
              size="md"
              fields={[
                { name: "subject", label: t("admin.subject"), type: "text", required: true },
                { name: "category", label: t("admin.category"), type: "select", initial: "other", options: CASE_CATEGORIES.map((c) => ({ value: c, label: t(`admin.cat_${c}` as TKey) })) },
                { name: "priority", label: t("admin.priority"), type: "select", initial: "normal", options: CASE_PRIORITIES.map((p) => ({ value: p, label: t(`admin.pr_${p}` as TKey) })) },
                { name: "transactionId", label: t("admin.linkTransaction"), type: "text" },
                { name: "accountId", label: t("admin.customerId"), type: "text" },
                { name: "merchantId", label: t("admin.merchantId"), type: "text" },
                { name: "note", label: t("admin.note"), type: "textarea" },
              ]}
              done={t("admin.done")}
              next={(d) => `/admin/support/${(d as { id: string }).id}`}
            />
          ) : null
        }
      >
        <Notice tone="neutral">{t("admin.priorityGuide")}</Notice>
        <FilterForm
          label={t("admin.filters")}
          submit={t("admin.filter")}
          reset={t("admin.reset")}
          resetHref="/admin/support"
          fields={[
            { name: "status", label: t("admin.status"), type: "select", value: sp.status ?? "active", options: [{ value: "active", label: t("admin.activeCases") }, ...CASE_STATUSES.map((s) => ({ value: s, label: t(`admin.cs_${s}` as TKey) }))] },
            { name: "priority", label: t("admin.priority"), type: "select", value: sp.priority, options: [{ value: "", label: t("admin.all") }, ...CASE_PRIORITIES.map((p) => ({ value: p, label: t(`admin.pr_${p}` as TKey) }))] },
            { name: "mine", label: t("admin.assignedToMe"), type: "select", value: sp.mine, options: [{ value: "", label: t("admin.all") }, { value: "1", label: t("admin.yes") }] },
          ]}
        />
        <AdminTable
          caption={t("admin.navSupport")}
          rows={r.items}
          rowKey={(c) => c.id}
          empty={t("admin.emptyList")}
          columns={[
            { key: "r", label: t("admin.reference"), cell: (c) => <Link href={`/admin/support/${c.id}`}><Ref>{c.reference}</Ref></Link> },
            { key: "s", label: t("admin.subject"), cell: (c) => c.subject },
            { key: "c", label: t("admin.category"), cell: (c) => t(`admin.cat_${c.category}` as TKey) },
            { key: "p", label: t("admin.priority"), cell: (c) => <Pill tone={statusTone(c.priority)}>{t(`admin.pr_${c.priority}` as TKey)}</Pill> },
            { key: "st", label: t("admin.status"), cell: (c) => <Pill tone={statusTone(c.status)}>{t(`admin.cs_${c.status}` as TKey)}</Pill> },
            { key: "a", label: t("admin.assignee"), cell: (c) => c.assigneeName ?? "—" },
            { key: "u", label: t("admin.updated"), cell: (c) => <When at={c.updatedAt} tz={tz} /> },
          ]}
        />
        <Pager next={r.next} params={sp} path="/admin/support" label={t("admin.nextPage")} />
      </Section>
    </>
  );
}
