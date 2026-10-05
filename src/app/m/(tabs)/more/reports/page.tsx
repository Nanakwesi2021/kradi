import Link from "next/link";
import { Header } from "@/components/ui/Header";
import { Forbidden } from "@/components/ui/Forbidden";
import { Money } from "@/components/ui/Money";
import { getDb } from "@/server/db/client";
import { getDailySeries, getReports } from "@/server/domain/dashboard";
import { getLocale, getT, merchantCan, pageTitle } from "@/server/page";

export const generateMetadata = pageTitle("titles.reports");

type Period = "today" | "7d" | "30d";
const PERIODS: Period[] = ["today", "7d", "30d"];

/** M21 (owner/manager). Simple numbers first; one chart; ageing of what is owed. */
export default async function Reports({ searchParams }: { searchParams: Promise<{ period?: string }> }) {
  const { ctx, allowed } = await merchantCan("reports.read");
  const [t, locale] = [await getT(), await getLocale()];
  if (!allowed) return <Forbidden title={t("states.forbiddenTitle")} body={t("states.forbiddenBody")} backHref="/m/more" backLabel={t("common.back")} />;
  const requested = (await searchParams).period;
  const period = PERIODS.find((p) => p === requested) ?? "7d";
  const db = await getDb();
  const [r, series] = await Promise.all([getReports(db, ctx, period), getDailySeries(db, ctx, 7)]);
  const days = series.map((s) => s.day);
  const byDay = new Map(series.map((s) => [s.day, s]));
  const max = Math.max(1, ...series.flatMap((s) => [s.creditMinor, s.collectedMinor]));
  const totalAging = r.aging.under30 + r.aging.from30to60 + r.aging.over60 || 1;
  const pct = (v: number) => `${Math.round((v * 100) / totalAging)}%`;
  const labels: Record<Period, string> = { today: t("reports.today"), "7d": t("reports.days7"), "30d": t("reports.days30") };
  const kpis = [
    { label: t("reports.creditGiven"), v: r.creditMinor, cls: "c-credit" },
    { label: t("reports.collected"), v: r.collectedMinor, cls: "c-pay" },
    { label: t("reports.outstanding"), v: r.outstandingMinor, cls: "" },
    { label: t("reports.cashSales"), v: r.cashMinor, cls: "" },
  ];
  return (
    <>
      <Header title={t("reports.title")} backHref="/m/more" backLabel={t("common.back")} />
      <div className="scroll" style={{ gap: 14 }}>
        <nav className="seg" aria-label={t("reports.title")}>
          {PERIODS.map((p) => (
            <Link key={p} href={`/m/more/reports?period=${p}`} aria-current={p === period ? "page" : undefined} replace>
              {labels[p]}
            </Link>
          ))}
        </nav>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 8 }}>
          {kpis.map((k) => (
            <div key={k.label} className="card pad">
              <div className="cap">{k.label}</div>
              <Money minor={k.v} locale={locale} currency={false} className={`h2 ${k.cls}`} />
            </div>
          ))}
        </div>
        <figure className="card pad stack-sm" style={{ margin: 0, gap: 12 }}>
          <figcaption className="between">
            <span className="t1">{t("reports.days7")}</span>
            <span className="cap" style={{ display: "flex", gap: 10 }}>
              <span>
                <span aria-hidden="true" style={{ display: "inline-block", width: 10, height: 10, background: "var(--credit)", borderRadius: 2 }} /> {t("reports.creditGiven")}
              </span>
              <span>
                <span aria-hidden="true" style={{ display: "inline-block", width: 10, height: 10, background: "var(--pay)", borderRadius: 2 }} /> {t("reports.collected")}
              </span>
            </span>
          </figcaption>
          <div style={{ display: "flex", gap: 4 }} dir="ltr">
            {days.map((d) => {
              const s = byDay.get(d);
              const c = s?.creditMinor ?? 0;
              const p = s?.collectedMinor ?? 0;
              return (
                <div key={d} style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", gap: 6 }}>
                  <div style={{ height: 120, display: "flex", alignItems: "flex-end", gap: 3 }}>
                    <span style={{ width: 12, height: Math.round((c / max) * 120), background: "var(--credit)", borderRadius: "3px 3px 0 0" }} />
                    <span style={{ width: 12, height: Math.round((p / max) * 120), background: "var(--pay)", borderRadius: "3px 3px 0 0" }} />
                  </div>
                  <span className="cap num">{d.slice(8)}</span>
                </div>
              );
            })}
          </div>
          <table className="sr-only">
            <caption>{t("reports.days7")}</caption>
            <tbody>
              {days.map((d) => (
                <tr key={d}>
                  <th scope="row">{d}</th>
                  <td>
                    {t("reports.creditGiven")}: <Money minor={byDay.get(d)?.creditMinor ?? 0} locale={locale} />
                  </td>
                  <td>
                    {t("reports.collected")}: <Money minor={byDay.get(d)?.collectedMinor ?? 0} locale={locale} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </figure>
        <div className="card pad stack-sm" style={{ gap: 10 }}>
          <span className="t1">{t("reports.aging")}</span>
          <div className="bar" style={{ height: 14 }} aria-hidden="true">
            <span style={{ width: pct(r.aging.under30), background: "var(--pay)" }} />
            <span style={{ width: pct(r.aging.from30to60), background: "var(--warn)" }} />
            <span style={{ width: pct(r.aging.over60), background: "var(--err)" }} />
          </div>
          <div className="kv">
            <span className="k">{t("reports.aging0")}</span>
            <Money minor={r.aging.under30} locale={locale} className="t1" />
          </div>
          <div className="kv">
            <span className="k">{t("reports.aging30")}</span>
            <Money minor={r.aging.from30to60} locale={locale} className="t1" />
          </div>
          <div className="kv">
            <span className="k">{t("reports.aging60")}</span>
            <Money minor={r.aging.over60} locale={locale} className="t1" />
          </div>
        </div>
      </div>
    </>
  );
}
