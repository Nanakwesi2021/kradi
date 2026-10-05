import Link from "next/link";
import { notFound } from "next/navigation";
import { getDb } from "@/server/db/client";
import { adminPage } from "@/server/admin/page";
import { transactionDetail } from "@/server/admin/transactions";
import { getSetting } from "@/server/admin/settings";
import { AppError } from "@/server/errors";
import { pageTitle } from "@/server/page";
import type { TKey } from "@/i18n/translate";
import { AdminForbidden } from "@/features/admin/Forbidden";
import { AdminAction } from "@/features/admin/AdminAction";
import { AdminTable, Dl, Notice, Pill, Section } from "@/features/admin/ui";
import { Mad, Ref, When, statusTone } from "@/features/admin/format";

export const generateMetadata = pageTitle("titles.admin");
export const dynamic = "force-dynamic";

/** Transaction detail (§21) and the only financial action an admin has: request a correction (§22). */
export default async function TransactionPage({ params }: { params: Promise<{ id: string }> }) {
  const { allowed, t, locale, actor, can } = await adminPage("transaction.view");
  if (!allowed || !actor) return <AdminForbidden t={t} />;
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const db = await getDb();
  const d = await transactionDetail(db, actor, id).catch((e) => {
    if (e instanceof AppError && e.code === "NOT_FOUND") notFound();
    throw e;
  });
  const tz = await getSetting(db, "reporting_timezone");
  const x = d.transaction;
  return (
    <>
      <div className="adm-section-head">
        <h1 className="h1">
          <Ref>{x.reference}</Ref>
        </h1>
        <Pill tone={statusTone(x.status)}>{t(`admin.txs_${x.status}` as TKey)}</Pill>
      </div>
      <Notice tone="neutral">{t("admin.immutableNote")}</Notice>
      <div className="adm-two">
        <Dl
          items={[
            [t("admin.type"), t(`admin.tx_${x.type}` as TKey)],
            [t("admin.amount"), <Mad key="a" minor={x.amountMinor} locale={locale} />],
            [t("admin.balanceAfter"), <Mad key="b" minor={x.balanceAfterMinor} locale={locale} />],
            [t("admin.source"), t(`admin.src_${x.source}` as TKey)],
            [t("admin.actor"), x.actorName ?? "—"],
            [t("admin.date"), <When key="d" at={x.createdAt} tz={tz} />],
            [t("admin.recordedOnDevice"), <When key="r" at={x.clientRecordedAt} tz={tz} />],
          ]}
        />
        <Dl
          items={[
            [t("admin.merchant"), can!("merchant.view") ? <Link key="m" href={`/admin/merchants/${d.merchant.id}`}><Ref>{d.merchant.reference}</Ref> · {d.merchant.name}</Link> : d.merchant.name],
            [t("admin.shop"), d.shop.name],
            [t("admin.customer"), can!("customer.view") ? <Link key="c" href={`/admin/customers/${d.customer.id}`}><Ref>{d.customer.reference}</Ref> · {d.customer.name}</Link> : <Ref key="c">{d.customer.reference}</Ref>],
            [t("admin.reversedBy"), d.reversedBy ? <Link key="rb" href={`/admin/transactions/${d.reversedBy.id}`}><Ref>{d.reversedBy.reference}</Ref></Link> : "—"],
            [t("admin.reverses"), d.reverses ? <Link key="rv" href={`/admin/transactions/${d.reverses.id}`}><Ref>{d.reverses.reference}</Ref></Link> : "—"],
            [t("admin.syncRecord"), d.sync ? <span key="s">{t(`admin.sync_${d.sync.status}` as TKey)} · ×{d.sync.receiveCount} · <Ref>{d.sync.deviceId ?? "—"}</Ref></span> : "—"],
          ]}
        />
      </div>
      {can!("transaction.correct.request") ? (
        <Section title={t("admin.correction")} id="corr">
          {d.correctable ? (
            <AdminAction
              label={t("admin.requestCorrection")}
              title={t("admin.requestCorrectionTitle", { ref: x.reference })}
              consequence={t("admin.requestCorrectionEffect")}
              path={`/api/admin/transactions/${x.id}/corrections`}
              fields={[
                {
                  name: "kind",
                  label: t("admin.correctionKind"),
                  type: "select",
                  initial: "wrong_amount",
                  options: ["wrong_amount", "wrong_customer", "duplicate", "other"].map((v) => ({ value: v, label: t(`success.reason${v === "wrong_amount" ? "WrongAmount" : v === "wrong_customer" ? "WrongCustomer" : v === "duplicate" ? "Duplicate" : "Other"}` as TKey) })),
                },
                { name: "replacementAmountMinor", label: t("admin.replacementAmount"), type: "amount" },
              ]}
              confirm
              danger
              done={t("admin.correctionRequested")}
            />
          ) : (
            <p className="cap">{t("admin.notCorrectable")}</p>
          )}
        </Section>
      ) : null}
      {d.corrections.length ? (
        <Section title={t("admin.navCorrections")} id="corrs">
          <AdminTable
            caption={t("admin.navCorrections")}
            rows={d.corrections}
            rowKey={(c) => c.id}
            empty={t("admin.emptyList")}
            columns={[
              { key: "s", label: t("admin.status"), cell: (c) => <Pill tone={statusTone(c.status)}>{t(`admin.ap_${c.status}` as TKey)}</Pill> },
              { key: "r", label: t("admin.reason"), cell: (c) => c.reason },
              { key: "d", label: t("admin.date"), cell: (c) => <When at={c.requestedAt} tz={tz} /> },
            ]}
          />
        </Section>
      ) : null}
      <div className="adm-two">
        <Section title={t("admin.onlinePayments")} id="pay">
          <AdminTable
            caption={t("admin.onlinePayments")}
            rows={d.payments}
            rowKey={(p) => p.id}
            empty={t("admin.emptyList")}
            columns={[
              { key: "r", label: t("admin.providerReference"), cell: (p) => <Ref>{p.providerReference ?? "—"}</Ref> },
              { key: "s", label: t("admin.status"), cell: (p) => <Pill tone={statusTone(p.status)}>{t(`admin.ps_${p.status}` as TKey)}</Pill> },
            ]}
          />
        </Section>
        <Section title={t("admin.navNotifications")} id="msg">
          <AdminTable
            caption={t("admin.navNotifications")}
            rows={d.notifications}
            rowKey={(n) => n.id}
            empty={t("admin.emptyList")}
            columns={[
              { key: "t", label: t("admin.type"), cell: (n) => <Ref>{n.template}</Ref> },
              { key: "s", label: t("admin.status"), cell: (n) => <Pill tone={statusTone(n.status)}>{t(`admin.ns_${n.status}` as TKey)}</Pill> },
            ]}
          />
        </Section>
      </div>
      <Section title={t("admin.auditHistory")} id="audit">
        <AdminTable
          caption={t("admin.auditHistory")}
          rows={d.audit}
          rowKey={(a) => `${a.action}-${String(a.createdAt)}-${a.requestId}`}
          empty={t("admin.emptyList")}
          columns={[
            { key: "d", label: t("admin.date"), cell: (a) => <When at={a.createdAt} tz={tz} /> },
            { key: "a", label: t("admin.action"), cell: (a) => <Ref>{a.action}</Ref> },
            { key: "r", label: t("admin.requestId"), cell: (a) => <Ref>{a.requestId?.slice(0, 8) ?? "—"}</Ref> },
          ]}
        />
      </Section>
    </>
  );
}
