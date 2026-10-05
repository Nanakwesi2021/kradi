import Link from "next/link";
import { Header } from "@/components/ui/Header";
import { LinkButton } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { Money } from "@/components/ui/Money";
import { TxRow } from "@/components/ui/Rows";
import { EmptyState } from "@/components/ui/States";
import { getDb } from "@/server/db/client";
import { listShopLedger, type LedgerFilter, type LedgerRow } from "@/server/domain/ledger";
import { parseShopLedgerQuery } from "@/server/api/query";
import { getLocale, getT, requireMerchant, pageTitle } from "@/server/page";
import { dayKey, formatDay } from "@/lib/dates";

export const generateMetadata = pageTitle("titles.activity");

type SP = Record<string, string | undefined>;

/** Calendar days in the shop timezone for the quick period chips. */
function periodDays(tz: string) {
  const now = Date.now();
  const ago = (n: number) => dayKey(new Date(now - n * 86_400_000), tz);
  return { today: ago(0), d6: ago(6), d29: ago(29) };
}

/**
 * M19: every money event in the shop, day by day, with each day's net.
 * Filters (type, period, state) are a plain GET form evaluated in SQL, so
 * they work without JavaScript and never load the whole ledger.
 */
export default async function Activity({ searchParams }: { searchParams: Promise<SP> }) {
  const ctx = await requireMerchant();
  const [t, locale, db] = [await getT(), await getLocale(), await getDb()];
  const sp = await searchParams;
  const q = parseShopLedgerQuery(new URLSearchParams(Object.entries(sp).filter((e): e is [string, string] => typeof e[1] === "string")));
  const tz = ctx.shop.timezone;
  const page = await listShopLedger(db, ctx.shop.id, { ...q, limit: 30, timezone: tz });

  // Day nets count lines still standing; a corrected line is shown struck through but not added.
  const groups: { key: string; rows: LedgerRow[]; credit: number; paid: number }[] = [];
  for (const r of page.items) {
    const key = dayKey(r.postedAt, tz);
    let g = groups[groups.length - 1];
    if (!g || g.key !== key) groups.push((g = { key, rows: [], credit: 0, paid: 0 }));
    g.rows.push(r);
    if (r.status !== "reversed" && r.type === "credit") g.credit += r.amountMinor;
    if (r.status !== "reversed" && r.type === "payment") g.paid += r.amountMinor;
  }

  const keep = (over: SP) => {
    const p = new URLSearchParams();
    const merged: SP = { filter: q.filter === "all" ? undefined : q.filter, status: q.status, from: q.from, to: q.to, account: q.accountId, ...over };
    for (const [k, v] of Object.entries(merged)) if (v) p.set(k, v);
    const s = p.toString();
    return s ? `/m/activity?${s}` : "/m/activity";
  };
  const { today, d6, d29 } = periodDays(tz);
  const periods = [
    { label: t("activity.today"), from: today, to: today },
    { label: t("activity.last7"), from: d6, to: today },
    { label: t("activity.last30"), from: d29, to: today },
  ];
  const filtered = Boolean(q.status || q.from || q.to || q.accountId);
  const tabs: { f: LedgerFilter; label: string }[] = [
    { f: "all", label: t("activity.all") },
    { f: "credits", label: t("activity.credits") },
    { f: "payments", label: t("activity.payments") },
    { f: "reversals", label: t("activity.reversals") },
  ];
  return (
    <>
      <Header title={t("activity.title")} />
      <div style={{ padding: "0 16px 8px", display: "grid", gap: 8 }}>
        <nav className="seg" aria-label={t("activity.title")}>
          {tabs.map((x) => (
            <Link key={x.f} href={keep({ filter: x.f === "all" ? undefined : x.f })} aria-current={x.f === q.filter ? "page" : undefined} replace>
              {x.label}
            </Link>
          ))}
        </nav>
        <div className="chips scroll-x" role="group" aria-label={t("activity.period")}>
          {periods.map((p) => (
            <Link key={p.label} className="chip" href={keep({ from: p.from, to: p.to })} aria-current={q.from === p.from && q.to === p.to ? "true" : undefined} replace>
              {p.label}
            </Link>
          ))}
        </div>
        <details className="card" open={Boolean(q.status) || (Boolean(q.from || q.to) && !periods.some((p) => p.from === q.from && p.to === q.to))}>
          <summary className="pad" style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer", minHeight: 44 }}>
            <Icon name="sliders" size={20} />
            <span className="grow t1">{t("activity.filters")}</span>
          </summary>
          <form method="get" action="/m/activity" className="pad stack-sm" style={{ paddingTop: 0, gap: 12 }}>
            {q.filter !== "all" ? <input type="hidden" name="filter" value={q.filter} /> : null}
            {q.accountId ? <input type="hidden" name="account" value={q.accountId} /> : null}
            <div className="row2">
              <div>
                <label className="lbl" htmlFor="f-from">
                  {t("activity.from")}
                </label>
                <div className="field" dir="ltr">
                  <input id="f-from" type="date" name="from" defaultValue={q.from} max={today} />
                </div>
              </div>
              <div>
                <label className="lbl" htmlFor="f-to">
                  {t("activity.to")}
                </label>
                <div className="field" dir="ltr">
                  <input id="f-to" type="date" name="to" defaultValue={q.to} max={today} />
                </div>
              </div>
            </div>
            <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
              <legend className="lbl">{t("activity.status")}</legend>
              <div className="chips">
                {(
                  [
                    ["", t("activity.statusAll")],
                    ["posted", t("activity.statusPosted")],
                    ["reversed", t("activity.statusReversed")],
                  ] as const
                ).map(([v, label]) => (
                  <label key={v} className="chip" style={{ position: "relative" }}>
                    <input type="radio" name="status" value={v} defaultChecked={(q.status ?? "") === v} className="sr-only" />
                    {label}
                  </label>
                ))}
              </div>
            </fieldset>
            <button type="submit" className="btn b-ink sm">
              {t("activity.apply")}
            </button>
          </form>
        </details>
        {filtered ? (
          <Link className="cap" href={keep({ status: undefined, from: undefined, to: undefined, account: undefined })} replace style={{ display: "inline-flex", alignItems: "center", gap: 6, minHeight: 44 }}>
            <Icon name="x" size={16} />
            {t("activity.clear")}
          </Link>
        ) : null}
      </div>
      {groups.length === 0 ? (
        <EmptyState icon="activity" title={filtered || q.filter !== "all" ? t("activity.emptyFiltered") : t("empty.noActivity")} />
      ) : (
        <div style={{ background: "var(--surface)", borderTop: "1px solid var(--line)" }}>
          {groups.map((g) => (
            <section key={g.key} aria-label={formatDay(g.rows[0]!.postedAt, locale, new Date(), tz)}>
              <h2 className="day">
                <span>{formatDay(g.rows[0]!.postedAt, locale, new Date(), tz)}</span>
                <span className="num">
                  {g.credit ? <Money minor={g.credit} locale={locale} sign="+" currency={false} className="c-credit" /> : null}
                  {g.credit && g.paid ? " · " : null}
                  {g.paid ? <Money minor={g.paid} locale={locale} sign="-" currency={false} className="c-pay" /> : null}
                </span>
              </h2>
              {g.rows.map((r) => (
                <TxRow key={r.id} tx={{ ...r, balanceAfterMinor: undefined }} title={r.accountName} href={`/m/tx/${r.id}?view=detail`} locale={locale} />
              ))}
            </section>
          ))}
        </div>
      )}
      {page.next ? (
        <div style={{ padding: 16 }}>
          <LinkButton variant="ghost" size="sm" href={keep({ beforeAt: page.next.at, beforeId: page.next.id })}>
            {t("carnet.loadMore")}
          </LinkButton>
        </div>
      ) : null}
    </>
  );
}
