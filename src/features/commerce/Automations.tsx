"use client";

import { useState } from "react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { ChipGroup, TextField } from "@/components/ui/Fields";
import { useI18n } from "@/i18n/client";
import type { TKey } from "@/i18n/translate";
import { parseAmountToMinor } from "@/lib/money";
import { formatQty, useAction } from "./shared";

export interface AutomationRow {
  id: string;
  name: string;
  trigger: string;
  action: string;
  status: string;
  recentRuns: { status: string; createdAt: string }[];
}
export interface TaskRow {
  id: string;
  kind: string;
  title: string;
  source: string;
  createdAt: string;
}
export interface SuggestionRow {
  productId: string;
  name: string;
  unit: string;
  status: string;
  suggestedQtyMilli: number | null;
  daysOfCover: number | null;
  basis: string;
  supplier: { name: string } | null;
}

const TRIGGERS = ["low_stock", "sale_completed", "purchase_received", "new_customer", "payment_completed", "large_outstanding_balance", "customer_inactive"] as const;
/** System task titles are translated; titles written by the merchant in an automation are shown as typed. */
const KNOWN_TITLES = new Set(["low_stock", "offline_price_difference", "reorder", ...["sale_completed", "purchase_received", "new_customer", "payment_completed", "large_outstanding_balance", "customer_inactive"]]);
const ACTIONS = ["create_task", "notify_team", "request_approval", "recommend_reorder"] as const;

/**
 * Automations, tasks and reorder estimates (§47–§57, §92–§94). An automation
 * can only create a task for the team; a suggestion is an estimate that a
 * person turns into a purchase order (or not).
 */
export function Automations({ automations, tasks, suggestions, canManage }: { automations: AutomationRow[] | null; tasks: TaskRow[]; suggestions: SuggestionRow[] | null; canManage: boolean }) {
  const { t, locale } = useI18n();
  const { run, busy } = useAction();
  const [f, setF] = useState({ name: "", trigger: "low_stock" as (typeof TRIGGERS)[number], action: "create_task" as (typeof ACTIONS)[number], min: "" });

  return (
    <div className="stack-sm" style={{ gap: 14 }}>
      <section className="card pad stack-sm" aria-labelledby="tasks">
        <h2 id="tasks" className="t1" style={{ margin: 0 }}>{t("com.tasks")}</h2>
        {!tasks.length ? <p className="cap" style={{ margin: 0 }}>{t("com.noTasks")}</p> : null}
        {tasks.map((x) => (
          <div key={x.id} className="between">
            <span>
              <Badge tone={x.kind === "alert" ? "warn" : "neutral"}>{t(`com.tk_${x.kind}` as TKey)}</Badge> {KNOWN_TITLES.has(x.title) ? t(`com.tt_${x.title}` as TKey) : x.title}
            </span>
            <span className="chips">
              <Button size="sm" variant="ghost" loading={busy} onClick={() => void run(`/api/m/commerce/tasks/${x.id}`, { method: "PATCH", body: { status: "done" } }, "com.taskDone")}>{t("com.done")}</Button>
              <Button size="sm" variant="text" loading={busy} onClick={() => void run(`/api/m/commerce/tasks/${x.id}`, { method: "PATCH", body: { status: "dismissed" } })}>{t("com.dismiss")}</Button>
            </span>
          </div>
        ))}
      </section>

      {suggestions ? (
        <section className="card pad stack-sm" aria-labelledby="sugg">
          <h2 id="sugg" className="t1" style={{ margin: 0 }}>{t("com.reorder")}</h2>
          <p className="cap" style={{ margin: 0 }}>{t("com.reorderHelp")}</p>
          {suggestions.filter((s) => s.status === "reorder").map((s) => (
            <div key={s.productId} className="stack-sm">
              <div className="between">
                <span className="t1">{s.name}</span>
                <Badge tone="warn">{t("com.estimate")}</Badge>
              </div>
              <div className="cap">
                {s.suggestedQtyMilli !== null ? <>{t("com.suggested")} {formatQty(s.suggestedQtyMilli, s.unit, locale, t)}</> : null}
                {s.daysOfCover !== null ? <> · {t("com.daysOfCover")} {s.daysOfCover}</> : null}
                {s.supplier ? <> · {s.supplier.name}</> : null} · <bdi>{s.basis}</bdi>
              </div>
              <Button size="sm" variant="ghost" loading={busy} onClick={() => void run(`/api/m/commerce/recommendations/${s.productId}`, { body: {} }, "com.taskCreated")}>{t("com.makeTask")}</Button>
            </div>
          ))}
          {!suggestions.some((s) => s.status === "reorder") ? <p className="cap" style={{ margin: 0 }}>{t("com.noReorder")}</p> : null}
        </section>
      ) : null}

      {automations ? (
        <section className="card pad stack-sm" aria-labelledby="autos">
          <h2 id="autos" className="t1" style={{ margin: 0 }}>{t("com.automations")}</h2>
          <p className="cap" style={{ margin: 0 }}>{t("com.automationsHelp")}</p>
          {automations.map((a) => (
            <div key={a.id} className="between">
              <span>
                <span className="t1">{a.name}</span>
                <span className="cap"> · {t(`com.tr_${a.trigger}` as TKey)} → {t(`com.ac_${a.action}` as TKey)}</span>
              </span>
              <span className="chips">
                <Badge tone={a.status === "active" ? "pay" : a.status === "failed" ? "err" : "neutral"}>{t(`com.as_${a.status}` as TKey)}</Badge>
                {canManage ? (
                  <Button size="sm" variant="text" loading={busy} onClick={() => void run(`/api/m/commerce/automations/${a.id}`, { method: "PATCH", body: { status: a.status === "active" ? "paused" : "active" } })}>
                    {t(a.status === "active" ? "com.pause" : "com.resume")}
                  </Button>
                ) : null}
              </span>
            </div>
          ))}
          {canManage ? (
            <div className="stack-sm">
              <TextField label={t("com.automationName")} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} maxLength={80} />
              <ChipGroup label={t("com.when")} value={f.trigger} onChange={(v) => setF({ ...f, trigger: v, action: v === "low_stock" ? f.action : f.action === "recommend_reorder" ? "create_task" : f.action })} options={TRIGGERS.map((v) => ({ value: v, label: t(`com.tr_${v}` as TKey) }))} />
              <ChipGroup label={t("com.then")} value={f.action} onChange={(v) => setF({ ...f, action: v })} options={ACTIONS.filter((v) => v !== "recommend_reorder" || f.trigger === "low_stock").map((v) => ({ value: v, label: t(`com.ac_${v}` as TKey) }))} />
              {f.trigger === "large_outstanding_balance" || f.trigger === "sale_completed" ? <TextField label={t(f.trigger === "sale_completed" ? "com.minTotal" : "com.minBalance")} inputMode="decimal" value={f.min} onChange={(e) => setF({ ...f, min: e.target.value })} /> : null}
              <Button
                variant="ghost"
                loading={busy}
                disabled={!f.name.trim() || (f.trigger === "large_outstanding_balance" && !parseAmountToMinor(f.min))}
                onClick={async () => {
                  const m = parseAmountToMinor(f.min);
                  const conditions = m ? (f.trigger === "sale_completed" ? { minTotalMinor: m } : { minBalanceMinor: m }) : undefined;
                  if (await run("/api/m/commerce/automations", { body: { name: f.name, trigger: f.trigger, action: f.action, conditions } }, "com.automationCreated")) setF({ ...f, name: "", min: "" });
                }}
              >
                {t("com.addAutomation")}
              </Button>
            </div>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
