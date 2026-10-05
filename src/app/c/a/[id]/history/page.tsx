import Link from "next/link";
import { notFound } from "next/navigation";
import { Header } from "@/components/ui/Header";
import { LinkButton } from "@/components/ui/Button";
import { TxRow } from "@/components/ui/Rows";
import { getDb } from "@/server/db/client";
import { myLedger, requireOwnAccount } from "@/server/domain/portal";
import type { LedgerFilter } from "@/server/domain/ledger";
import { getLocale, getT, orNotFound, requireActor, pageTitle } from "@/server/page";
import { dayKey, formatDay } from "@/lib/dates";
import { uuid } from "@/lib/validation";

export const generateMetadata = pageTitle("titles.myHistory");
const FILTERS: LedgerFilter[] = ["all", "credits", "payments"];

/** C03: the same immutable lines the shop sees, including corrections. */
export default async function CustomerHistory({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ filter?: string; beforeSeq?: string }>;
}) {
  const actor = await requireActor();
  const id = uuid.safeParse((await params).id);
  if (!id.success) notFound();
  const sp = await searchParams;
  const filter = FILTERS.find((f) => f === sp.filter) ?? "all";
  const n = Number(sp.beforeSeq);
  const beforeSeq = Number.isSafeInteger(n) && n > 0 ? n : undefined;
  const [t, locale, db] = [await getT(), await getLocale(), await getDb()];
  const a = await orNotFound(requireOwnAccount(db, actor, id.data));
  const page = await myLedger(db, actor, a.id, { filter, beforeSeq });
  const tabs: { f: LedgerFilter; label: string }[] = [
    { f: "all", label: t("history.all") },
    { f: "credits", label: t("history.credits") },
    { f: "payments", label: t("history.payments") },
  ];
  const groups: { key: string; label: string; rows: typeof page.items }[] = [];
  for (const x of page.items) {
    const key = dayKey(x.occurredAt);
    const g = groups[groups.length - 1];
    if (g && g.key === key) g.rows.push(x);
    else groups.push({ key, label: formatDay(x.occurredAt, locale), rows: [x] });
  }
  return (
    <>
      <Header title={t("cust.historyTitle")} backHref={`/c/a/${a.id}`} backLabel={t("common.back")} />
      <div style={{ padding: "0 16px 8px" }}>
        <nav className="seg" aria-label={t("cust.historyTitle")}>
          {tabs.map((x) => (
            <Link key={x.f} href={`/c/a/${a.id}/history${x.f === "all" ? "" : `?filter=${x.f}`}`} aria-current={x.f === filter ? "page" : undefined} replace>
              {x.label}
            </Link>
          ))}
        </nav>
      </div>
      {page.items.length === 0 ? (
        <p className="card pad t2" style={{ margin: 16 }}>
          {t("empty.noHistory")}
        </p>
      ) : (
        <div style={{ background: "var(--surface)", borderTop: "1px solid var(--line)" }}>
          {groups.map((g) => (
            <section key={g.key} aria-label={g.label}>
              <h2 className="day">{g.label}</h2>
              {g.rows.map((x) => (
                <TxRow key={x.id} tx={x} locale={locale} afterLabel="customer" href={`/c/a/${a.id}/tx/${x.id}`} />
              ))}
            </section>
          ))}
        </div>
      )}
      {page.next ? (
        <div style={{ padding: 16 }}>
          <LinkButton
            variant="ghost"
            size="sm"
            href={`/c/a/${a.id}/history?${new URLSearchParams({ ...(filter !== "all" ? { filter } : {}), beforeSeq: String(page.next.beforeSeq) })}`}
          >
            {t("carnet.loadMore")}
          </LinkButton>
        </div>
      ) : null}
    </>
  );
}
