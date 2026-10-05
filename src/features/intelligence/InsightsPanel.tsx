"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Icon } from "@/components/ui/Icon";
import { Money } from "@/components/ui/Money";
import { useI18n } from "@/i18n/client";
import type { TKey } from "@/i18n/translate";
import { useSync } from "@/client/offline/SyncProvider";
import { displayVars } from "./vars";

export interface InsightView {
  kind: string;
  priority: 1 | 2 | 3 | 4;
  vars: Record<string, number>;
  href: string;
}
export interface SummaryView {
  creditsRecorded: { count: number; minor: number };
  paymentsReceived: { count: number; minor: number; customers: number };
  customersOwing: number;
  outstandingMinor: number | null;
  pendingSync: number;
  refusedSync: number;
}

const PREF = "kredi.dailySummary";

/**
 * Merchant insights (Phase 12 §5–§6, §53, §62). A few prioritised lines and
 * an optional TODAY summary, computed on the server from the ledger. Offline
 * the figures may be stale, so they are replaced by one sentence; recording
 * credits and payments is never affected.
 */
export function InsightsPanel({ summary, insights }: { summary: SummaryView | null; insights: InsightView[] }) {
  const { t, locale } = useI18n();
  const { indicator } = useSync();
  const [showSummary, setShowSummary] = useState(true);
  useEffect(() => {
    try {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- read a per-device preference once after hydration
      setShowSummary(localStorage.getItem(PREF) !== "hidden");
    } catch {
      // storage unavailable: keep the default
    }
  }, []);
  const toggle = () => {
    const next = !showSummary;
    setShowSummary(next);
    try {
      localStorage.setItem(PREF, next ? "shown" : "hidden");
    } catch {
      // ignore
    }
  };

  if (indicator === "offline") {
    return (
      <p className="banner bg-neutral rounded" role="status" style={{ margin: 0 }}>
        <Icon name="wifioff" size={20} />
        {t("intel.offline")}
      </p>
    );
  }

  const text = (i: InsightView) => {
    const key = (i.kind === "overdue_customers" && "minor" in i.vars ? "intel.k_overdue_customers_amount" : `intel.k_${i.kind}`) as TKey;
    return t(key, displayVars(i.vars, locale));
  };
  const tone = (p: number) => (p === 1 ? "bg-warn" : p === 2 ? "bg-credit" : p === 3 ? "bg-sync" : "bg-neutral");
  const icon = (k: string) => (k.startsWith("sync") ? "cloud" : k === "failed_messages" ? "msg" : k === "reminder_candidates" ? "bell" : k === "activity_down" ? "chart" : k === "open_disputes" ? "flag" : "alert");

  return (
    <section className="stack-sm" aria-labelledby="intel-title" style={{ gap: 10 }}>
      <div className="between">
        <h2 className="sec" id="intel-title" style={{ margin: 0 }}>
          {t("intel.title")}
        </h2>
        {summary ? (
          <button type="button" className="cap" onClick={toggle} aria-expanded={showSummary} style={{ background: "none", border: 0, padding: 4, cursor: "pointer", color: "var(--ink-2)" }}>
            {showSummary ? t("intel.hideSummary") : t("intel.showSummary")}
          </button>
        ) : null}
      </div>
      {summary && showSummary ? (
        <div className="card pad stack-sm" style={{ gap: 6 }} aria-label={t("intel.todayTitle")}>
          <div className="lbl">{t("intel.todayTitle")}</div>
          <dl style={{ display: "grid", gridTemplateColumns: "1fr auto", gap: "4px 12px", margin: 0 }}>
            <dt className="t2">{t("intel.creditsRecorded")} · {summary.creditsRecorded.count}</dt>
            <dd style={{ margin: 0 }}>
              <Money minor={summary.creditsRecorded.minor} locale={locale} className="t1 c-credit" />
            </dd>
            <dt className="t2">{t("intel.paymentsReceived")} · {summary.paymentsReceived.count}</dt>
            <dd style={{ margin: 0 }}>
              <Money minor={summary.paymentsReceived.minor} locale={locale} className="t1 c-pay" />
            </dd>
            <dt className="t2">{t("intel.customersOwing")}</dt>
            <dd className="t1 num" style={{ margin: 0 }}>
              {summary.customersOwing}
            </dd>
            {summary.outstandingMinor !== null ? (
              <>
                <dt className="t2">{t("intel.outstanding")}</dt>
                <dd style={{ margin: 0 }}>
                  <Money minor={summary.outstandingMinor} locale={locale} className="t1" />
                </dd>
              </>
            ) : null}
            <dt className="t2">{t("intel.pendingSync")}</dt>
            <dd className="t1 num" style={{ margin: 0 }}>
              {summary.pendingSync}
            </dd>
            <dt className="t2">{t("intel.alerts")}</dt>
            <dd className="t1 num" style={{ margin: 0 }}>
              {insights.filter((i) => i.priority === 1).length}
            </dd>
          </dl>
        </div>
      ) : null}
      {insights.length ? (
        <ul className="list" style={{ listStyle: "none", padding: 0, margin: 0 }}>
          {insights.map((i) => (
            <li key={i.kind}>
              <Link className="row" href={i.href}>
                <span className={`ic-c ${tone(i.priority)}`} aria-hidden="true">
                  <Icon name={icon(i.kind)} size={20} />
                </span>
                <span className="grow t2" style={{ color: "var(--ink)" }}>
                  {text(i)}
                </span>
                <Icon name="chev" size={18} />
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="cap" style={{ margin: 0 }}>
          {t("intel.allGood")}
        </p>
      )}
    </section>
  );
}
