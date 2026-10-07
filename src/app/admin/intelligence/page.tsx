import Link from "next/link";
import { getDb } from "@/server/db/client";
import { adminPage } from "@/server/admin/page";
import { getSetting } from "@/server/admin/settings";
import { pageTitle } from "@/server/page";
import { intelligenceCenter } from "@/server/intelligence/center";
import { healthOverview } from "@/server/intelligence/health";
import { listModels } from "@/server/intelligence/registry";
import { modelHealth } from "@/server/intelligence/evaluation";
import { REVIEW_TRANSITIONS } from "@/server/intelligence/anomalies";
import type { TKey } from "@/i18n/translate";
import { AdminForbidden } from "@/features/admin/Forbidden";
import { AdminAction, RunButton } from "@/features/admin/AdminAction";
import { AdminTable, Dl, Kpi, Notice, Pill, Section } from "@/features/admin/ui";
import { Mad, Ref, When, statusTone } from "@/features/admin/format";

export const generateMetadata = pageTitle("adminIntel.title");
export const dynamic = "force-dynamic";

type Anomaly = Awaited<ReturnType<typeof intelligenceCenter>>["security"][number];

const sevTone = (s: string): "err" | "warn" | "credit" | "neutral" => (s === "critical" ? "err" : s === "high" ? "warn" : s === "medium" ? "credit" : "neutral");

/**
 * Admin Intelligence Center (Phase 12 §54–§56). Every alert shows what
 * happened, why, the data behind it and the next step; reviewing records a
 * conclusion and nothing else. Sections follow the admin's permissions.
 */
export default async function Intelligence() {
  const { allowed, t, locale, actor, can } = await adminPage("intelligence.view");
  if (!allowed || !actor) return <AdminForbidden t={t} />;
  const db = await getDb();
  const [c, tz, health, models, mh] = await Promise.all([intelligenceCenter(db, actor), getSetting(db, "reporting_timezone"), healthOverview(db, actor), listModels(db, actor), modelHealth(db, actor)]);
  const canReview = can!("intelligence.review");
  const canManage = can!("intelligence.manage");
  const num = (x: unknown) => (x === null || x === undefined ? "—" : String(x));
  const count = (cat: string) => c.counts.filter((x) => x.category === cat).reduce((a, x) => a + x.n, 0);

  const anomalyList = (items: Anomaly[]) =>
    items.length ? (
      <div className="stack-sm" style={{ gap: 12 }}>
        {items.map((a) => (
          <article key={a.id} className="card pad stack-sm" style={{ gap: 6 }} aria-labelledby={`an-${a.id}`}>
            <div className="between" style={{ gap: 8, flexWrap: "wrap" }}>
              <strong id={`an-${a.id}`}>
                <Pill tone={sevTone(a.severity)}>{t(`adminIntel.sev_${a.severity}` as TKey)}</Pill> <Ref>{a.rule}</Ref>
              </strong>
              <span className="cap">
                <When at={a.createdAt} tz={tz} />
              </span>
            </div>
            <Dl
              items={[
                [t("adminIntel.what"), a.what],
                [t("adminIntel.why"), a.why],
                [t("adminIntel.evidence"), <code key="e" dir="ltr" style={{ whiteSpace: "pre-wrap", wordBreak: "break-word", fontSize: 12 }}>{JSON.stringify(a.evidence)}</code>],
                [t("adminIntel.nextStep"), a.nextStep],
              ]}
            />
            <div className="between" style={{ gap: 8, flexWrap: "wrap" }}>
              <span className="cap">
                {a.shopId ? <Link href={`/admin/shops/${a.shopId}`}>{t("admin.shop")}</Link> : null} · {a.detectorVersion}
              </span>
              {canReview && (REVIEW_TRANSITIONS[a.status] ?? []).length ? (
                <AdminAction
                  label={t("adminIntel.review")}
                  title={t("adminIntel.reviewTitle")}
                  consequence={t("adminIntel.reviewConsequence")}
                  path={`/api/admin/intelligence/anomalies/${a.id}/review`}
                  fields={[{ name: "outcome", label: t("adminIntel.outcome"), type: "select", initial: REVIEW_TRANSITIONS[a.status]![0]!, options: REVIEW_TRANSITIONS[a.status]!.map((o) => ({ value: o, label: t(`adminIntel.o_${o}` as TKey) })) }]}
                  done={t("admin.done")}
                />
              ) : null}
            </div>
          </article>
        ))}
      </div>
    ) : (
      <p className="cap">{t("adminIntel.noneOpen")}</p>
    );

  return (
    <>
      <Section title={t("adminIntel.title")} id="intel" actions={canReview ? <RunButton label={t("adminIntel.runNow")} path="/api/admin/intelligence/run" done={t("adminIntel.runDone")} /> : null}>
        <Notice tone="neutral">{t("adminIntel.intro")}</Notice>
        <div className="adm-grid">
          {(["security", "transaction", "operations", "payments", "reconciliation"] as const).map((cat) => (
            <Kpi
              key={cat}
              label={cat === "transaction" || cat === "reconciliation" ? `${t("adminIntel.financial")} · ${cat}` : cat === "payments" ? t("admin.navPayments") : t(`adminIntel.${cat}` as TKey)}
              value={count(cat)}
              tone={count(cat) ? "warn" : "pay"}
              href={`#${cat === "transaction" || cat === "reconciliation" ? "fin" : cat === "security" ? "sec" : "ops"}`}
            />
          ))}
        </div>
        {locale !== "en" ? <p className="cap">{t("adminIntel.explanationsEnglish")}</p> : null}
      </Section>

      <Section title={t("adminIntel.security")} id="sec">
        {anomalyList(c.security)}
      </Section>

      <Section title={t("adminIntel.financial")} id="fin">
        {anomalyList(c.financial.anomalies)}
        <h3 className="lbl">{t("adminIntel.reconQueue")}</h3>
        <Notice tone="neutral">{c.financial.reconciliation.note}</Notice>
        <AdminTable
          caption={t("adminIntel.reconQueue")}
          rows={c.financial.reconciliation.queue.slice(0, 30)}
          rowKey={(r) => r.id}
          empty={t("adminIntel.noData")}
          columns={[
            { key: "p", label: "#", cell: (r) => r.priority },
            { key: "k", label: t("adminIntel.rule"), cell: (r) => <Ref>{r.kind}</Ref> },
            { key: "e", label: t("adminIntel.why"), cell: (r) => r.explanation },
            { key: "pay", label: t("admin.navPayments"), cell: (r) => (r.paymentId ? <Link href={`/admin/payments?q=${r.paymentId}`}><Ref>{r.paymentId.slice(0, 8)}</Ref></Link> : "—") },
            { key: "at", label: t("admin.started"), cell: (r) => <When at={r.createdAt} tz={tz} /> },
          ]}
        />
      </Section>

      <Section title={t("adminIntel.operations")} id="ops">
        {anomalyList(c.operations.anomalies)}
        <h3 className="lbl">{t("adminIntel.candidates")}</h3>
        <Notice tone="neutral">{t("adminIntel.candidateHint")}</Notice>
        <AdminTable
          caption={t("adminIntel.candidates")}
          rows={c.operations.incidentCandidates}
          rowKey={(r) => r.cluster.source + r.cluster.key}
          empty={t("adminIntel.noData")}
          columns={[
            { key: "t", label: t("admin.subject"), cell: (r) => r.suggestedTitle },
            { key: "s", label: t("admin.severity"), cell: (r) => <Pill tone={statusTone(r.suggestedSeverity)}>{t(`admin.sev_${r.suggestedSeverity}` as TKey)}</Pill> },
            { key: "rel", label: t("adminIntel.relatedIncidents"), cell: (r) => (r.relatedIncidents.length ? r.relatedIncidents.map((i) => <Link key={i.id} href={`/admin/incidents/${i.id}`}><Ref>{i.reference}</Ref></Link>) : t("adminIntel.none")) },
            {
              key: "a",
              label: "",
              cell: (r) =>
                can!("incident.manage") ? (
                  <AdminAction
                    label={t("adminIntel.createIncident")}
                    title={t("adminIntel.createIncident")}
                    path="/api/admin/incidents"
                    reason={false}
                    body={{ title: r.suggestedTitle.slice(0, 140), severity: r.suggestedSeverity, service: r.service }}
                    fields={[{ name: "impact", label: t("admin.impact"), type: "textarea", required: true }]}
                    done={t("admin.done")}
                    next="/admin/incidents/:id"
                  />
                ) : null,
            },
          ]}
        />
        <h3 className="lbl">{t("adminIntel.errors")}</h3>
        <AdminTable
          caption={t("adminIntel.errors")}
          rows={c.operations.errors.slice(0, 30)}
          rowKey={(r) => r.source + r.key}
          empty={t("adminIntel.noData")}
          columns={[
            { key: "s", label: t("admin.service"), cell: (r) => r.source },
            { key: "k", label: t("adminIntel.rule"), cell: (r) => <Ref>{r.key}</Ref> },
            { key: "n", label: t("adminIntel.total"), cell: (r) => r.count },
            { key: "sh", label: t("admin.navMerchants"), cell: (r) => r.shops },
            { key: "d", label: t("adminIntel.evidence"), cell: (r) => <code dir="ltr" style={{ fontSize: 12, wordBreak: "break-word" }}>{JSON.stringify(r.dims)}</code> },
          ]}
        />
        <h3 className="lbl">{t("adminIntel.stuck")}</h3>
        <Notice tone="neutral">{c.operations.offline.note}</Notice>
        <AdminTable
          caption={t("adminIntel.stuck")}
          rows={c.operations.offline.longOffline}
          rowKey={(r) => r.deviceId + r.shopId}
          empty={t("adminIntel.noData")}
          columns={[
            { key: "d", label: "Device", cell: (r) => <Link href={`/admin/sync?deviceId=${encodeURIComponent(r.deviceId)}`}><Ref>{r.deviceId}</Ref></Link> },
            { key: "v", label: "App", cell: (r) => r.appVersion ?? "—" },
            { key: "q", label: t("intel.pendingSync"), cell: (r) => r.queueSize },
            { key: "h", label: "h", cell: (r) => r.offlineHours ?? "—" },
          ]}
        />
        <h3 className="lbl">{t("adminIntel.byVersion")}</h3>
        <AdminTable
          caption={t("adminIntel.byVersion")}
          rows={c.operations.offline.byVersion}
          rowKey={(r) => String(r.appVersion)}
          empty={t("adminIntel.noData")}
          columns={[
            { key: "v", label: "App", cell: (r) => r.appVersion ?? "—" },
            { key: "d", label: "Devices", cell: (r) => r.devices },
            { key: "o", label: t("adminIntel.total"), cell: (r) => r.ops },
            { key: "r", label: t("adminIntel.failures"), cell: (r) => `${r.refused}${r.refusalRatePct !== null ? ` (${r.refusalRatePct}%)` : ""}` },
          ]}
        />
        <h3 className="lbl">{t("adminIntel.providers")}</h3>
        <Notice tone="neutral">{c.operations.payments.note}</Notice>
        <AdminTable
          caption={t("adminIntel.providers")}
          rows={c.operations.payments.providers}
          rowKey={(r) => r.provider}
          empty={t("adminIntel.noData")}
          columns={[
            { key: "p", label: t("adminIntel.provider"), cell: (r) => r.provider },
            { key: "f", label: "24 h", cell: (r) => `${r.last24h.failed}/${r.last24h.completed}${r.last24h.failureRatePct !== null ? ` (${r.last24h.failureRatePct}%)` : ""}` },
            { key: "b", label: "7 d", cell: (r) => `${r.previous7d.failed}/${r.previous7d.completed}${r.previous7d.failureRatePct !== null ? ` (${r.previous7d.failureRatePct}%)` : ""}` },
            { key: "l", label: "p50/p95 s", cell: (r) => `${r.last24h.p50ConfirmSec ?? "—"} / ${r.last24h.p95ConfirmSec ?? "—"}` },
            { key: "n", label: "needs_review", cell: (r) => r.needsReview },
          ]}
        />
      </Section>

      <Section title={t("adminIntel.growth")} id="growth">
        <h3 className="lbl">{t("adminIntel.churn")}</h3>
        <Notice tone="neutral">{t("adminIntel.churnNote")}</Notice>
        <div className="adm-grid">
          {(["HIGH", "MEDIUM", "LOW"] as const).map((l) => (
            <Kpi key={l} label={t(`adminIntel.lvl_${l}` as TKey)} value={c.growth.churn.counts[l]} tone={l === "HIGH" ? "err" : l === "MEDIUM" ? "warn" : "pay"} />
          ))}
        </div>
        <AdminTable
          caption={t("adminIntel.churn")}
          rows={c.growth.churn.items.slice(0, 50)}
          rowKey={(r) => r.shopId}
          empty={t("adminIntel.noData")}
          columns={[
            { key: "s", label: t("admin.shop"), cell: (r) => <Link href={`/admin/shops/${r.shopId}`}>{r.shopName}</Link> },
            { key: "l", label: t("admin.status"), cell: (r) => <Pill tone={r.level === "HIGH" ? "err" : "warn"}>{t(`adminIntel.lvl_${r.level}` as TKey)}</Pill> },
            { key: "r", label: t("adminIntel.why"), cell: (r) => r.reasons.map((x) => t(`adminIntel.reason_${x.code}` as TKey, x as unknown as Record<string, string | number>)).join(" · ") },
            { key: "n", label: t("adminIntel.nextStep"), cell: (r) => r.recommendations[0] ?? "—" },
          ]}
        />
        <h3 className="lbl">{t("adminIntel.billing")}</h3>
        <Dl
          items={[
            ...Object.entries(c.growth.billing.byStatus).map(([k, v]) => [k, String(v)] as [string, string]),
            [t("adminIntel.pastDue"), String(c.growth.billing.renewalRisk.pastDue.length)],
            [t("adminIntel.trialsEnding"), String(c.growth.billing.renewalRisk.trialsEndingIn7Days.length)],
          ]}
        />
        <h3 className="lbl">{t("adminIntel.forecast")}</h3>
        {c.growth.forecast.status === "INSUFFICIENT_DATA" ? <Notice tone="neutral">{t("adminIntel.insufficient")}</Notice> : null}
        <AdminTable
          caption={t("adminIntel.forecast")}
          rows={[...c.growth.forecast.actual.filter((a) => a.mrrMinor > 0), ...c.growth.forecast.forecast]}
          rowKey={(r) => r.kind + r.month}
          empty={t("adminIntel.noData")}
          columns={[
            { key: "m", label: "Month", cell: (r) => <span dir="ltr">{r.month}</span> },
            { key: "k", label: "", cell: (r) => <Pill tone={r.kind === "ACTUAL" ? "pay" : "sync"}>{r.kind === "ACTUAL" ? t("adminIntel.actual") : t("adminIntel.forecastLabel")}</Pill> },
            { key: "v", label: "MRR", cell: (r) => <Mad minor={r.mrrMinor} locale={locale} /> },
            { key: "r", label: t("adminIntel.range"), cell: (r) => ("lowMinor" in r ? <><Mad minor={r.lowMinor} locale={locale} /> – <Mad minor={r.highMinor} locale={locale} /></> : "—") },
          ]}
        />
        <Dl
          items={[
            [t("adminIntel.method"), c.growth.forecast.methodology],
            [t("adminIntel.dataPeriod"), c.growth.forecast.dataPeriod ? `${c.growth.forecast.dataPeriod.from} → ${c.growth.forecast.dataPeriod.to} (${c.growth.forecast.dataPeriod.months})` : "—"],
            [t("adminIntel.forecastPeriod"), c.growth.forecast.forecastPeriod ? `${c.growth.forecast.forecastPeriod.from} → ${c.growth.forecast.forecastPeriod.to}` : "—"],
            [t("adminIntel.uncertainty"), c.growth.forecast.uncertainty ? c.growth.forecast.uncertainty.method : "—"],
            [t("adminIntel.assumptions"), c.growth.forecast.assumptions.join(" ")],
          ]}
        />
      </Section>

      {c.support ? (
        <Section title={t("adminIntel.supportClusters")} id="support">
          <AdminTable
            caption={t("adminIntel.supportClusters")}
            rows={c.support}
            rowKey={(r) => r.category}
            empty={t("adminIntel.noData")}
            columns={[
              { key: "c", label: t("admin.category"), cell: (r) => t(`admin.cat_${r.category}` as TKey) },
              { key: "o", label: t("adminIntel.o_open"), cell: (r) => r.open },
              { key: "t", label: t("adminIntel.total"), cell: (r) => r.total },
              { key: "s", label: t("admin.navMerchants"), cell: (r) => r.shops },
            ]}
          />
        </Section>
      ) : null}

      {c.ai ? (
        <Section title={t("adminIntel.ai")} id="ai">
          <Dl
            items={[
              [t("adminIntel.provider"), c.ai.controls.provider.configured ? `${c.ai.controls.provider.provider} · ${c.ai.controls.provider.model}` : t("adminIntel.notConfigured")],
              [t("adminIntel.budgetToday"), `${(c.ai.today.spendMicros / 1e6).toFixed(4)} / ${(c.ai.today.budgetMicros / 1e6).toFixed(2)} USD`],
              ["ai_daily_requests_per_shop", String(c.ai.controls.dailyRequestsPerShop)],
              ["ai_allowed_tools", c.ai.controls.allowedTools.join(", ")],
              ["ai_usage_retention_days / ai_logging_level", `${c.ai.controls.retentionDays} / ${c.ai.controls.loggingLevel}`],
            ]}
          />
          {!c.ai.controls.providerCallsAllowed ? <Notice tone="neutral">{t("adminIntel.providerOff")}</Notice> : null}
          <AdminTable
            caption={t("adminIntel.ai")}
            rows={c.ai.byModel}
            rowKey={(r) => r.feature + r.provider + r.model}
            empty={t("adminIntel.noData")}
            columns={[
              { key: "m", label: t("adminIntel.provider"), cell: (r) => `${r.provider} · ${r.model}` },
              { key: "r", label: t("adminIntel.requests"), cell: (r) => r.requests },
              { key: "f", label: t("adminIntel.failures"), cell: (r) => `${r.failures} (+${r.refused} refused)` },
              { key: "t", label: t("adminIntel.tokens"), cell: (r) => `${r.inputTokens} / ${r.outputTokens}` },
              { key: "c", label: t("adminIntel.cost"), cell: (r) => `${(r.costMicros / 1e6).toFixed(4)} USD` },
              { key: "l", label: t("adminIntel.latency"), cell: (r) => `${r.p50Ms ?? "—"} / ${r.p95Ms ?? "—"} ms` },
            ]}
          />
          <h3 className="lbl">{t("adminIntel.decisions")}</h3>
          <Dl items={c.ai.decisions.map((d) => [d.decision, String(d.n)] as [string, string])} />
        </Section>
      ) : null}

      <Section title={t("adminIntel.health")} id="health">
        <Notice tone="neutral">{t("adminIntel.healthNote", { version: health.version })}</Notice>
        <div className="adm-kpis">
          {(["HEALTHY", "STABLE", "AT_RISK", "DORMANT"] as const).map((s) => (
            <Kpi key={s} label={t(`adminIntel.h_${s}` as TKey)} value={health.counts[s]} />
          ))}
        </div>
        <AdminTable
          caption={t("adminIntel.health")}
          rows={health.items}
          rowKey={(r) => r.shopId}
          empty={t("adminIntel.noData")}
          columns={[
            { key: "s", label: t("admin.shop"), cell: (r) => <Link href={`/admin/shops/${r.shopId}`}>{r.shopId.slice(0, 8)}</Link> },
            { key: "st", label: t("adminIntel.state"), cell: (r) => <Pill tone={r.state === "AT_RISK" ? "warn" : "neutral"}>{t(`adminIntel.h_${r.state}` as TKey)}</Pill> },
            { key: "sig", label: t("adminIntel.signals"), cell: (r) => <code dir="ltr" style={{ fontSize: 12, whiteSpace: "pre-wrap" }}>{r.signals.map((x) => JSON.stringify(x)).join("\n")}</code> },
            { key: "c", label: t("adminIntel.customers"), cell: (r) => r.customers },
          ]}
        />
      </Section>

      <Section title={t("adminIntel.models")} id="models">
        <Notice tone="neutral">{t("adminIntel.modelsNote")}</Notice>
        <AdminTable
          caption={t("adminIntel.models")}
          rows={models}
          rowKey={(m) => m.id}
          empty={t("adminIntel.noData")}
          columns={[
            { key: "id", label: t("adminIntel.model"), cell: (m) => <span><Ref>{m.id}</Ref><span className="cap" style={{ display: "block" }}>{m.type} · {m.card.audience}</span></span> },
            { key: "v", label: t("adminIntel.versions"), cell: (m) => <span className="cap">{m.versions.map((v) => `${v.version} (${v.status})`).join(", ")}</span> },
            { key: "a", label: t("adminIntel.active"), cell: (m) => <span className="mono">{m.deployment.active ?? "—"}</span> },
            { key: "sh", label: t("adminIntel.shadow"), cell: (m) => <span className="mono">{m.deployment.shadow ?? "—"}</span> },
            {
              key: "act",
              label: t("adminIntel.actions"),
              cell: (m) =>
                canManage ? (
                  <span className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                    <AdminAction label={t("adminIntel.deploy")} title={`${t("adminIntel.deploy")} ${m.id}`} consequence={t("adminIntel.deployConsequence")} path={`/api/admin/intelligence/models/${m.id}`} body={{ action: "deploy" }} fields={[{ name: "version", label: t("adminIntel.version"), type: "select", required: true, options: m.versions.filter((v) => v.status === "ACTIVE" || v.status === "DEPRECATED").map((v) => ({ value: v.version, label: v.version })), initial: m.versions[0]!.version }]} confirm done={t("adminIntel.done")} />
                    <AdminAction label={t("adminIntel.shadowAction")} title={`${t("adminIntel.shadowAction")} ${m.id}`} consequence={t("adminIntel.shadowConsequence")} path={`/api/admin/intelligence/models/${m.id}`} body={{ action: "shadow" }} fields={[{ name: "version", label: t("adminIntel.version"), type: "select", required: true, options: m.versions.filter((v) => v.status !== "RETIRED").map((v) => ({ value: v.version, label: v.version })), initial: m.versions.at(-1)!.version }]} confirm done={t("adminIntel.done")} />
                    {m.history.length ? <AdminAction label={t("adminIntel.rollback")} title={`${t("adminIntel.rollback")} ${m.id}`} consequence={t("adminIntel.rollbackConsequence")} path={`/api/admin/intelligence/models/${m.id}`} body={{ action: "rollback" }} confirm danger done={t("adminIntel.done")} /> : null}
                  </span>
                ) : null,
            },
          ]}
        />
      </Section>

      <Section title={t("adminIntel.modelHealth")} id="model-health">
        <Notice tone="neutral">{t("adminIntel.modelHealthNote", { pending: mh.outcomesPending })}</Notice>
        <AdminTable
          caption={t("adminIntel.evaluation")}
          rows={mh.evaluation.flatMap((e) => Object.entries(e.versions).map(([v, m]) => ({ id: `${e.modelId}|${v}`, modelId: e.modelId, version: v, m: m as Record<string, unknown> })))}
          rowKey={(r) => r.id}
          empty={t("adminIntel.noOutcomes")}
          columns={[
            { key: "m", label: t("adminIntel.model"), cell: (r) => <span className="mono">{r.version}</span> },
            { key: "n", label: "n", cell: (r) => num(r.m.n) },
            { key: "b", label: t("adminIntel.baseRate"), cell: (r) => num(r.m.baseRate) },
            { key: "br", label: "Brier", cell: (r) => num(r.m.brier) },
            { key: "auc", label: "AUC", cell: (r) => num(r.m.auc) },
            { key: "p", label: t("adminIntel.precision"), cell: (r) => num(r.m.precision) },
            { key: "rc", label: t("adminIntel.recall"), cell: (r) => num(r.m.recall) },
          ]}
        />
        <AdminTable
          caption={t("adminIntel.drift")}
          rows={mh.drift.items}
          rowKey={(r) => `${r.modelId}|${r.version}`}
          empty={t("adminIntel.noData")}
          columns={[
            { key: "m", label: t("adminIntel.model"), cell: (r) => <span className="mono">{r.version}</span> },
            { key: "o", label: t("adminIntel.psiOutput"), cell: (r) => r.outputPsi },
            { key: "f", label: t("adminIntel.psiFeature"), cell: (r) => r.featurePsi },
            { key: "l", label: t("adminIntel.level"), cell: (r) => <Pill tone={r.level === "material" ? "err" : r.level === "moderate" ? "warn" : "neutral"}>{t(`adminIntel.drift_${r.level}` as TKey)}</Pill> },
          ]}
        />
      </Section>

      <Section title={t("adminIntel.feedback")} id="feedback">
        <AdminTable
          caption={t("adminIntel.feedback")}
          rows={c.ruleFeedback}
          rowKey={(r) => r.rule}
          empty={t("adminIntel.noData")}
          columns={[
            { key: "r", label: t("adminIntel.rule"), cell: (r) => <Ref>{r.rule}</Ref> },
            { key: "t", label: t("adminIntel.total"), cell: (r) => r.total },
            { key: "rv", label: t("adminIntel.reviewed"), cell: (r) => r.reviewed },
            { key: "fp", label: t("adminIntel.o_false_positive"), cell: (r) => r.falsePositive },
            { key: "p", label: t("adminIntel.precision"), cell: (r) => (r.precision === null ? t("adminIntel.precisionNA") : `${r.precision}%`) },
          ]}
        />
      </Section>
    </>
  );
}
