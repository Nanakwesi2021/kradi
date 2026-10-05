import Link from "next/link";
import { notFound } from "next/navigation";
import { getDb } from "@/server/db/client";
import { adminPage } from "@/server/admin/page";
import { caseDetail, CASE_PRIORITIES } from "@/server/admin/support";
import { getSetting } from "@/server/admin/settings";
import { AppError } from "@/server/errors";
import { pageTitle } from "@/server/page";
import { supportCaseIntelligence } from "@/server/intelligence/operations";
import type { TKey } from "@/i18n/translate";
import { AdminForbidden } from "@/features/admin/Forbidden";
import { AdminAction } from "@/features/admin/AdminAction";
import { Dl, Pill, Section } from "@/features/admin/ui";
import { Ref, When, statusTone } from "@/features/admin/format";

export const generateMetadata = pageTitle("titles.admin");
export const dynamic = "force-dynamic";

/** Case with its links and append-only timeline (§30). */
export default async function CasePage({ params }: { params: Promise<{ id: string }> }) {
  const { allowed, t, actor, can } = await adminPage("support.view");
  if (!allowed || !actor) return <AdminForbidden t={t} />;
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const db = await getDb();
  const d = await caseDetail(db, actor, id).catch((e) => {
    if (e instanceof AppError && e.code === "NOT_FOUND") notFound();
    throw e;
  });
  const tz = await getSetting(db, "reporting_timezone");
  // Phase 12 §19–§20: suggestions only; an error here never hides the case.
  const intel = await supportCaseIntelligence(db, actor, id).catch(() => null);
  const c = d.case;
  const manage = can!("support.manage") && c.status !== "closed";
  const link = (href: string | null, text: string) => (href ? <Link href={href}><Ref>{text}</Ref></Link> : "—");
  return (
    <>
      <div className="adm-section-head">
        <h1 className="h1">
          <Ref>{c.reference}</Ref> · {c.subject}
        </h1>
        <Pill tone={statusTone(c.status)}>{t(`admin.cs_${c.status}` as TKey)}</Pill>
      </div>
      {manage ? (
        <div className="adm-actions">
          <AdminAction label={t("admin.addNote")} title={t("admin.addNote")} path={`/api/admin/support/${c.id}`} method="PATCH" reason={false} fields={[{ name: "note", label: t("admin.note"), type: "textarea", required: true }]} done={t("admin.done")} />
          <AdminAction
            label={t("admin.changeStatus")}
            title={t("admin.changeStatus")}
            path={`/api/admin/support/${c.id}`}
            method="PATCH"
            reason={false}
            fields={[
              { name: "status", label: t("admin.status"), type: "select", initial: d.transitions[0], options: d.transitions.map((s) => ({ value: s, label: t(`admin.cs_${s}` as TKey) })) },
              { name: "resolution", label: t("admin.resolution"), type: "textarea" },
            ]}
            done={t("admin.done")}
          />
          <AdminAction
            label={t("admin.assign")}
            title={t("admin.assign")}
            path={`/api/admin/support/${c.id}`}
            method="PATCH"
            reason={false}
            fields={[{ name: "assignTo", label: t("admin.assignee"), type: "select", initial: d.assignees[0]?.userId, options: d.assignees.map((a) => ({ value: a.userId, label: `${a.name ?? "—"} · ${t(`admin.role_${a.role}` as TKey)}` })) }]}
            done={t("admin.done")}
          />
          <AdminAction label={t("admin.priority")} title={t("admin.priority")} path={`/api/admin/support/${c.id}`} method="PATCH" reason={false} fields={[{ name: "priority", label: t("admin.priority"), type: "select", initial: c.priority, options: CASE_PRIORITIES.map((p) => ({ value: p, label: t(`admin.pr_${p}` as TKey) })) }]} done={t("admin.done")} />
        </div>
      ) : null}
      <div className="adm-two">
        <Dl
          items={[
            [t("admin.category"), t(`admin.cat_${c.category}` as TKey)],
            [t("admin.priority"), t(`admin.pr_${c.priority}` as TKey)],
            [t("admin.created"), <When key="c" at={c.createdAt} tz={tz} />],
            [t("admin.updated"), <When key="u" at={c.updatedAt} tz={tz} />],
            [t("admin.resolution"), c.resolution ?? "—"],
          ]}
        />
        <Dl
          items={[
            [t("admin.merchant"), link(c.merchantId ? `/admin/merchants/${c.merchantId}` : null, c.merchantId?.slice(0, 8) ?? "")],
            [t("admin.shop"), link(c.shopId ? `/admin/shops/${c.shopId}` : null, c.shopId?.slice(0, 8) ?? "")],
            [t("admin.customer"), link(c.accountId ? `/admin/customers/${c.accountId}` : null, c.accountId?.slice(0, 8) ?? "")],
            [t("admin.linkTransaction"), link(c.transactionId ? `/admin/transactions/${c.transactionId}` : null, c.transactionId?.slice(0, 8) ?? "")],
            [t("admin.navPayments"), link(c.paymentId ? `/admin/payments?q=${c.paymentId}` : null, c.paymentId?.slice(0, 8) ?? "")],
            [t("admin.navSync"), link(c.syncOperationId ? `/admin/sync?status=` : null, c.syncOperationId?.slice(0, 8) ?? "")],
          ]}
        />
      </div>
      {intel ? (
        <Section title={t("adminIntel.caseTitle")} id="ci">
          <p className="cap">{t("adminIntel.caseNote")}</p>
          <Dl
            items={[
              [t("adminIntel.summary"), intel.summary],
              [t("adminIntel.suggestedCategory"), intel.suggestedCategory ? t(`admin.cat_${intel.suggestedCategory}` as TKey) : t("adminIntel.none")],
              [t("adminIntel.suggestedPriority"), intel.suggestedPriority ? t(`admin.pr_${intel.suggestedPriority}` as TKey) : t("adminIntel.none")],
              [t("adminIntel.relatedRecords"), intel.relevant.length ? intel.relevant.map((r) => `${r.type}: ${r.id} ${JSON.stringify(r.facts)}`).join(" · ") : t("adminIntel.none")],
              [
                t("adminIntel.duplicates"),
                intel.duplicates.length
                  ? intel.duplicates.map((x) => (
                      <Link key={x.id} href={`/admin/support/${x.id}`} style={{ marginInlineEnd: 8 }}>
                        <Ref>{x.reference}</Ref>
                      </Link>
                    ))
                  : t("adminIntel.none"),
              ],
              [
                t("adminIntel.relatedIncidents"),
                intel.relatedIncidents.length
                  ? intel.relatedIncidents.map((x) => (
                      <Link key={x.id} href={`/admin/incidents/${x.id}`} style={{ marginInlineEnd: 8 }}>
                        <Ref>{x.reference}</Ref>
                      </Link>
                    ))
                  : t("adminIntel.none"),
              ],
              [t("adminIntel.nextStep"), intel.nextStep],
            ]}
          />
        </Section>
      ) : null}
      <Section title={t("admin.timeline")} id="tl">
        <ol className="adm-timeline">
          {d.timeline.map((e) => (
            <li key={e.id}>
              <div className="cap">
                <When at={e.createdAt} tz={tz} /> · {e.actorName ?? "—"} · {t(`admin.ev_${e.kind}` as TKey)}
                {e.fromValue || e.toValue ? <> · <Ref>{`${e.fromValue ?? "—"} → ${e.toValue ?? "—"}`}</Ref></> : null}
              </div>
              {e.body ? <p className="t2" style={{ margin: 0, whiteSpace: "pre-wrap" }}>{e.body}</p> : null}
            </li>
          ))}
        </ol>
      </Section>
    </>
  );
}
