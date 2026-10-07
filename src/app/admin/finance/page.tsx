import { getDb } from "@/server/db/client";
import { adminPage, plain } from "@/server/admin/page";
import { getSetting } from "@/server/admin/settings";
import { pageTitle } from "@/server/page";
import { financeOverview } from "@/server/finance/overview";
import { moneyTrace } from "@/server/finance/trace";
import { searchPayments } from "@/server/finance/search";
import { reconciliationAssist } from "@/server/finance/assist";
import { AppError } from "@/server/errors";
import { AdminForbidden } from "@/features/admin/Forbidden";
import { AdminTable, FilterForm, Kpi, Notice, Pill, Section } from "@/features/admin/ui";
import { Mad, Ref, When } from "@/features/admin/format";
import { randomUUID } from "node:crypto";
import { AdminAction } from "@/features/admin/AdminAction";

export const generateMetadata = pageTitle("titles.admin");
export const dynamic = "force-dynamic";

const tone = (s: string) => (s === "critical" ? "err" : s === "high" ? "warn" : "neutral") as "err" | "warn" | "neutral";

/** Finance operations (Phase 17 §40, §64): read everything, act only through audited domain services. */
export default async function Finance({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { allowed, t, locale, actor, can } = await adminPage("finance.view");
  if (!allowed || !actor) return <AdminForbidden t={t} />;
  const sp = plain(await searchParams);
  const db = await getDb();
  const tz = await getSetting(db, "reporting_timezone");
  const o = await financeOverview(db);
  const trace = sp.trace ? await moneyTrace(db, actor, sp.trace).catch((e: unknown) => (e instanceof AppError ? e.code : "INTERNAL")) : null;
  const found = sp.q !== undefined ? await searchPayments(db, actor, { q: sp.q || undefined, reconciliation: sp.rec === "matched" || sp.rec === "exception" || sp.rec === "unreconciled" ? sp.rec : undefined }) : null;
  const openBy = (sev: string) => o.exceptions.counts.filter((c) => c.severity === sev && ["open", "investigating", "escalated"].includes(c.status)).reduce((s, c) => s + c.n, 0);
  const canAct = can?.("finance.reconcile") ?? false;
  // Phase 18: deterministic priority, explanation and candidates (read-only, audited view). Only when there is a queue.
  const assist = o.exceptions.open.length ? await reconciliationAssist(db, actor!, { limit: 20 }) : null;
  const canApprove = can?.("finance.approve") ?? false;
  const canConfigure = can?.("finance.configure") ?? false;

  return (
    <>
      <h1 className="h1">{t("fin.title")}</h1>
      <p className="t1">{t("fin.intro")}</p>
      <Notice tone={o.infrastructure.enabled ? "neutral" : "warn"}>
        {o.infrastructure.enabled ? t("fin.infraOn") : t("fin.infraOff")} · {t("fin.provider")}: {o.infrastructure.provider ?? t("fin.notConfigured")}
        {o.infrastructure.testMode ? ` · ${t("fin.testMode")}` : ""}
      </Notice>

      <div className="adm-kpis">
        <Kpi label={t("fin.openExceptions")} value={openBy("critical") + openBy("high") + openBy("medium") + openBy("low")} hint={`${t("fin.critical")}: ${openBy("critical")} · ${t("fin.high")}: ${openBy("high")}`} tone={openBy("critical") ? "err" : openBy("high") ? "warn" : "neutral"} />
        <Kpi label={t("fin.openReceivable")} value={<Mad minor={o.journal.openProviderReceivableMinor} locale={locale} />} />
        <Kpi label={o.journal.balanced ? t("fin.journalBalanced") : t("fin.journalUnbalanced")} value={<Mad minor={o.journal.totalDebits} locale={locale} />} tone={o.journal.balanced ? "pay" : "err"} />
      </div>

      <Section title={t("fin.trace")} id="trace">
        <FilterForm label={t("fin.trace")} submit={t("fin.traceGo")} reset={t("admin.reset")} resetHref="/admin/finance#trace" fields={[{ name: "trace", label: t("fin.traceHelp"), type: "text", value: sp.trace }]} />
        {typeof trace === "string" ? <Notice tone="warn">{t(`errors.${trace}` as never)}</Notice> : null}
        {trace && typeof trace !== "string" ? (
          <div className="card pad">
            <p className="cap">
              {t("fin.correlation")}: <span className="mono">{[...trace.correlation.requestIds, ...trace.correlation.eventCorrelationIds].slice(0, 6).join(" · ") || "—"}</span>
            </p>
            <h3 className="t1">{t("fin.domainA")}</h3>
            <pre className="mono cap" style={{ whiteSpace: "pre-wrap", overflowX: "auto" }}>{JSON.stringify(trace.domains.creditLedger, null, 2)}</pre>
            <h3 className="t1">{t("fin.domainC")}</h3>
            <pre className="mono cap" style={{ whiteSpace: "pre-wrap", overflowX: "auto" }}>{JSON.stringify(trace.domains.providerProcessing && { payment: trace.domains.providerProcessing.payment, attempts: trace.domains.providerProcessing.attempts, refunds: trace.domains.providerProcessing.refunds.map((r) => ({ id: r.id, status: r.status, providerReference: r.providerReference })), statement: trace.domains.providerProcessing.statement.map((l) => ({ id: l.providerTxnId, kind: l.kind, amountMinor: l.amountMinor })) }, null, 2)}</pre>
            <h3 className="t1">{t("fin.domainD")}</h3>
            <pre className="mono cap" style={{ whiteSpace: "pre-wrap", overflowX: "auto" }}>{JSON.stringify({ settlement: trace.domains.settlement, reconciliation: trace.domains.reconciliation, journal: trace.domains.clearingJournal }, null, 2)}</pre>
          </div>
        ) : null}
      </Section>

      {assist ? (
        <Section title={t("fin.queue")} id="queue">
          <Notice tone="neutral">{t("fin.queueNote", { version: assist.version })}</Notice>
          <div className="stack-sm" style={{ gap: 10 }}>
            {assist.items.map((x) => (
              <article key={x.reference} className="card pad stack-sm" style={{ gap: 6 }}>
                <div className="between" style={{ gap: 8, flexWrap: "wrap" }}>
                  <strong>
                    <Pill tone={x.priority === "CRITICAL" ? "err" : x.priority === "HIGH" ? "warn" : "neutral"}>{t(`fin.p_${x.priority}` as Parameters<typeof t>[0])}</Pill> <Ref>{x.reference}</Ref> <span className="mono cap">{x.type}</span>
                  </strong>
                  <span className="cap mono" dir="ltr">
                    {x.score} = {x.scoreParts.severity} + {x.scoreParts.amount} + {x.scoreParts.age} + {x.scoreParts.repetition}
                  </span>
                </div>
                <p className="t2" style={{ margin: 0 }}>{x.explanation.meaning}</p>
                <p className="cap" style={{ margin: 0 }}>{t("fin.firstCheck")}: {x.explanation.firstCheck}</p>
                {x.suggestions.length ? (
                  <ul className="cap" style={{ margin: 0, paddingInlineStart: 18 }}>
                    {x.suggestions.map((g) => (
                      <li key={g.id}>
                        {t("fin.candidate")}: <span className="mono" dir="ltr">{g.reference ?? g.id.slice(0, 8)}</span> · <Mad minor={g.amountMinor} locale={locale} /> · {g.status} · {g.hoursApart} h · {g.why}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </article>
            ))}
          </div>
        </Section>
      ) : null}

      <Section title={t("fin.exceptions")} id="exceptions">
        <AdminTable
          caption={t("fin.exceptions")}
          rowKey={(x) => x.id}
          empty={t("fin.noData")}
          rows={o.exceptions.open}
          columns={[
            { key: "ref", label: t("fin.exception"), cell: (x) => <Ref>{x.reference}</Ref> },
            { key: "type", label: t("fin.type"), cell: (x) => <span className="mono cap">{x.type}</span> },
            { key: "sev", label: t("fin.severity"), cell: (x) => <Pill tone={tone(x.severity)}>{x.severity}</Pill> },
            { key: "diff", label: t("fin.difference"), cell: (x) => (x.differenceMinor === null ? "—" : <Mad minor={x.differenceMinor} locale={locale} />) },
            { key: "refs", label: t("fin.references"), cell: (x) => <span className="mono cap">{[x.internalReference, x.externalReference].filter(Boolean).join(" ↔ ")}</span> },
            { key: "st", label: t("fin.status"), cell: (x) => x.status },
            { key: "at", label: t("fin.created"), cell: (x) => <When at={x.createdAt} tz={tz} /> },
            {
              key: "act",
              label: t("fin.actions"),
              cell: (x) =>
                canAct ? (
                  <span className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                    {x.status === "open" ? <AdminAction label={t("fin.investigate")} title={`${t("fin.investigate")} ${x.reference}`} consequence={t("fin.moveConsequence")} path={`/api/admin/finance/exceptions/${x.reference}`} method="PATCH" body={{ to: "investigating" }} reason={false} done={t("fin.done")} /> : null}
                    <AdminAction label={t("fin.resolve")} title={`${t("fin.resolve")} ${x.reference}`} consequence={t("fin.moveConsequence")} path={`/api/admin/finance/exceptions/${x.reference}`} method="PATCH" body={{ to: "resolved" }} fields={[{ name: "resolution", label: t("fin.resolution"), type: "textarea", required: true }]} reason={false} done={t("fin.done")} />
                    <AdminAction label={t("fin.waive")} title={`${t("fin.waive")} ${x.reference}`} consequence={t("fin.waiveConsequence")} path={`/api/admin/finance/exceptions/${x.reference}`} method="PATCH" body={{ to: "waived" }} fields={[{ name: "resolution", label: t("fin.resolution"), type: "textarea", required: true }]} reason={false} confirm danger done={t("fin.done")} />
                    {x.status !== "escalated" ? <AdminAction label={t("fin.escalate")} title={`${t("fin.escalate")} ${x.reference}`} consequence={t("fin.moveConsequence")} path={`/api/admin/finance/exceptions/${x.reference}`} method="PATCH" body={{ to: "escalated" }} fields={[{ name: "note", label: t("fin.note"), type: "textarea" }]} reason={false} done={t("fin.done")} /> : null}
                  </span>
                ) : null,
            },
          ]}
        />
      </Section>

      <Section
        title={t("fin.runs")}
        id="runs"
        actions={
          canAct && o.infrastructure.enabled ? (
            <AdminAction label={t("fin.run")} title={t("fin.run")} consequence={t("fin.runConsequence")} path="/api/admin/finance/reconciliation" fields={[{ name: "windowStart", label: t("fin.windowStart"), type: "text", required: true }, { name: "windowEnd", label: t("fin.windowEnd"), type: "text", required: true }]} reason={false} done={t("fin.done")} size="md" />
          ) : null
        }
      >
        <AdminTable
          caption={t("fin.runs")}
          rowKey={(r) => r.id}
          empty={t("fin.noData")}
          rows={o.runs}
          columns={[
            { key: "ref", label: t("fin.reconciliation"), cell: (r) => <Ref>{r.reference}</Ref> },
            { key: "w", label: t("fin.window"), cell: (r) => <span className="cap"><When at={r.windowStart} tz={tz} /> → <When at={r.windowEnd} tz={tz} /></span> },
            { key: "st", label: t("fin.status"), cell: (r) => <Pill tone={r.status === "exception" ? "err" : r.status === "matched" || r.status === "closed" ? "pay" : "neutral"}>{r.status}</Pill> },
            { key: "m", label: t("fin.matched"), cell: (r) => `${r.matchedCount} / ${r.krediCount + r.providerCount}` },
            { key: "x", label: t("fin.exceptions"), cell: (r) => r.exceptionCount },
            { key: "d", label: t("fin.difference"), cell: (r) => <Mad minor={r.differenceMinor} locale={locale} /> },
            { key: "a", label: t("fin.actions"), cell: (r) => (canAct && (r.status === "matched" || r.status === "resolved") ? <AdminAction label={t("fin.close")} title={`${t("fin.close")} ${r.reference}`} consequence={t("fin.closeConsequence")} path={`/api/admin/finance/reconciliation/${r.reference}/close`} reason={false} done={t("fin.done")} /> : null) },
          ]}
        />
      </Section>

      <Section
        title={t("fin.settlements")}
        id="settlements"
        actions={
          canAct && o.infrastructure.enabled ? (
            <AdminAction label={t("fin.importSettlements")} title={t("fin.importSettlements")} consequence={t("fin.importConsequence")} path="/api/admin/finance/settlements/import" fields={[{ name: "from", label: t("fin.fromDate"), type: "text", required: true }, { name: "to", label: t("fin.toDate"), type: "text", required: true }]} reason={false} done={t("fin.done")} size="md" />
          ) : null
        }
      >
        <AdminTable
          caption={t("fin.settlements")}
          rowKey={(b) => b.id}
          empty={t("fin.noData")}
          rows={o.batches}
          columns={[
            { key: "ref", label: t("fin.settlements"), cell: (b) => <Ref>{b.reference}</Ref> },
            { key: "date", label: t("fin.settlementDate"), cell: (b) => <span className="mono">{b.settlementDate}</span> },
            { key: "g", label: t("fin.gross"), cell: (b) => <Mad minor={b.grossMinor} locale={locale} /> },
            { key: "f", label: t("fin.fees"), cell: (b) => <Mad minor={b.feesMinor} locale={locale} /> },
            { key: "a", label: t("fin.adjustments"), cell: (b) => <Mad minor={b.adjustmentsMinor} locale={locale} /> },
            { key: "n", label: t("fin.net"), cell: (b) => <Mad minor={b.netMinor} locale={locale} /> },
            { key: "i", label: t("fin.items"), cell: (b) => b.itemCount },
            { key: "s", label: t("fin.status"), cell: (b) => b.status },
            { key: "r", label: t("fin.reconciliation"), cell: (b) => <Pill tone={b.reconciliationStatus === "exception" ? "err" : b.reconciliationStatus === "matched" ? "pay" : "neutral"}>{b.reconciliationStatus}</Pill> },
            {
              key: "act",
              label: t("fin.actions"),
              cell: (b) =>
                canAct && b.merchants.length ? (
                  <AdminAction
                    label={t("fin.requestAdjustment")}
                    title={`${t("fin.requestAdjustment")} ${b.reference}`}
                    consequence={t("fin.adjustmentConsequence")}
                    path="/api/admin/finance/adjustments"
                    // One key per rendered form: a retried submit never doubles; a new form is a new request.
                    body={{ batchReference: b.reference, idempotencyKey: `adj:${randomUUID()}` }}
                    fields={[
                      { name: "merchantId", label: t("fin.merchant"), type: "select", required: true, options: b.merchants.map((m) => ({ value: m.id, label: m.name })), initial: b.merchants[0]!.id },
                      { name: "direction", label: t("fin.direction"), type: "select", required: true, options: [{ value: "increase", label: t("fin.increase") }, { value: "decrease", label: t("fin.decrease") }], initial: "decrease" },
                      { name: "amountMinor", label: t("fin.amount"), type: "amount", required: true },
                      { name: "evidence", label: t("fin.evidence"), type: "textarea" },
                    ]}
                    confirm
                    done={t("fin.done")}
                  />
                ) : null,
            },
          ]}
        />
      </Section>

      <Section title={t("fin.approvals")} id="approvals">
        <AdminTable
          caption={t("fin.approvals")}
          rowKey={(a) => a.id}
          empty={t("fin.noData")}
          rows={o.approvals.filter((a) => a.status === "pending")}
          columns={[
            { key: "k", label: t("fin.type"), cell: (a) => <span className="mono cap">{a.kind}</span> },
            { key: "p", label: t("fin.references"), cell: (a) => <span className="mono cap">{JSON.stringify(a.payload)}</span> },
            { key: "r", label: t("fin.note"), cell: (a) => a.reason },
            { key: "at", label: t("fin.created"), cell: (a) => <When at={a.requestedAt} tz={tz} /> },
            {
              key: "act",
              label: t("fin.actions"),
              cell: (a) =>
                canApprove && a.requestedBy !== actor.userId ? (
                  <span className="row" style={{ gap: 6 }}>
                    <AdminAction label={t("fin.approve")} title={t("fin.approve")} consequence={t("fin.approveConsequence")} path={`/api/admin/finance/approvals/${a.id}`} body={{ kind: a.kind, decision: "approve" }} fields={[{ name: "note", label: t("fin.note"), type: "textarea", required: true }]} reason={false} confirm done={t("fin.done")} />
                    <AdminAction label={t("fin.reject")} title={t("fin.reject")} consequence={t("fin.approveConsequence")} path={`/api/admin/finance/approvals/${a.id}`} body={{ kind: a.kind, decision: "reject" }} fields={[{ name: "note", label: t("fin.note"), type: "textarea", required: true }]} reason={false} danger done={t("fin.done")} />
                  </span>
                ) : null,
            },
          ]}
        />
      </Section>

      <Section title={t("fin.search")} id="search">
        <FilterForm
          label={t("fin.search")}
          submit={t("admin.search")}
          reset={t("admin.reset")}
          resetHref="/admin/finance#search"
          fields={[
            { name: "q", label: t("fin.searchHelp"), type: "text", value: sp.q },
            { name: "rec", label: t("fin.reconciliation"), type: "select", value: sp.rec, options: [{ value: "", label: "—" }, { value: "matched", label: "matched" }, { value: "exception", label: "exception" }, { value: "unreconciled", label: "unreconciled" }] },
          ]}
        />
        {found ? (
          <AdminTable
            caption={t("fin.search")}
            rowKey={(p) => p.id}
            empty={t("fin.noData")}
            rows={found}
            columns={[
              { key: "id", label: "ID", cell: (p) => <a className="mono cap" href={`/admin/finance?trace=${p.id}#trace`}>{p.id.slice(0, 8)}</a> },
              { key: "shop", label: t("fin.shop"), cell: (p) => p.shopName },
              { key: "amt", label: t("fin.amount"), cell: (p) => <Mad minor={p.amountMinor} locale={locale} /> },
              { key: "st", label: t("fin.status"), cell: (p) => `${p.status} / ${p.ledgerStatus}` },
              { key: "ref", label: t("fin.references"), cell: (p) => <span className="mono cap">{p.providerReference ?? "—"}</span> },
              { key: "rec", label: t("fin.reconciliation"), cell: (p) => <Pill tone={p.reconciliation === "exception" ? "err" : p.reconciliation === "matched" ? "pay" : "neutral"}>{p.reconciliation}</Pill> },
              { key: "at", label: t("fin.created"), cell: (p) => <When at={p.createdAt} tz={tz} /> },
            ]}
          />
        ) : null}
      </Section>

      <Section title={t("fin.fees_")} id="fees">
        <AdminTable
          caption={t("fin.fees_")}
          rowKey={(f) => f.id}
          empty={t("fin.noData")}
          rows={o.fees}
          columns={[
            { key: "t", label: t("fin.feeType"), cell: (f) => <span className="mono cap">{f.feeType}{f.provider ? ` · ${f.provider}` : ""}</span> },
            { key: "v", label: t("fin.version"), cell: (f) => f.version },
            { key: "m", label: t("fin.method"), cell: (f) => f.method },
            { key: "r", label: t("fin.rate"), cell: (f) => <span className="mono">{(f.bps / 100).toFixed(2)}% + <Mad minor={f.fixedMinor} locale={locale} /></span> },
            { key: "e", label: t("fin.effective"), cell: (f) => <span className="cap"><When at={f.effectiveFrom} tz={tz} />{f.effectiveTo ? <> → <When at={f.effectiveTo} tz={tz} /></> : null}</span> },
          ]}
        />
      </Section>

      <Section
        title={t("fin.periods")}
        id="periods"
        actions={
          canConfigure ? (
            <AdminAction
              label={t("fin.periodAction")}
              title={t("fin.periodAction")}
              consequence={t("fin.periodConsequence")}
              path="/api/admin/finance/periods"
              fields={[
                { name: "period", label: t("fin.periodMonth"), type: "text", required: true },
                { name: "action", label: t("fin.actions"), type: "select", required: true, options: [{ value: "start_close", label: t("fin.startClose") }, { value: "close", label: t("fin.closePeriod") }, { value: "reopen", label: t("fin.reopenPeriod") }], initial: "start_close" },
              ]}
              reason={false}
              confirm
              done={t("fin.done")}
              size="md"
            />
          ) : null
        }
      >
        <AdminTable caption={t("fin.periods")} rowKey={(p) => p.id} empty={t("fin.noData")} rows={o.periods} columns={[{ key: "p", label: t("fin.period"), cell: (p) => <span className="mono">{p.period}</span> }, { key: "s", label: t("fin.status"), cell: (p) => p.status }, { key: "c", label: t("fin.created"), cell: (p) => <When at={p.closedAt} tz={tz} /> }]} />
      </Section>
    </>
  );
}
