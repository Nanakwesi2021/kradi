import Link from "next/link";
import { Header } from "@/components/ui/Header";
import { Icon } from "@/components/ui/Icon";
import { LinkButton } from "@/components/ui/Button";
import { Money } from "@/components/ui/Money";
import { EmptyState } from "@/components/ui/States";
import { getDb } from "@/server/db/client";
import { can } from "@/server/auth/permissions";
import { countByFilter, searchAccounts, type AccountFilter } from "@/server/domain/customers";
import { getMerchantDashboard } from "@/server/domain/dashboard";
import { getLocale, getT, requireMerchant, pageTitle } from "@/server/page";
import { CarnetList } from "@/features/customers/CarnetList";

export const generateMetadata = pageTitle("titles.carnet");

const FILTERS: AccountFilter[] = ["owing", "overdue", "near_limit", "all"];
const PAGE = 20;

/**
 * M13: customers + credit overview merged (decision D-02). Search is a plain
 * GET form, so it works before JavaScript loads; results are paginated
 * server-side.
 */
export default async function Carnet({ searchParams }: { searchParams: Promise<{ q?: string; filter?: string }> }) {
  const ctx = await requireMerchant();
  const [t, locale, db] = [await getT(), await getLocale(), await getDb()];
  const sp = await searchParams;
  const q = (sp.q ?? "").slice(0, 60).trim();
  const filter = FILTERS.find((f) => f === sp.filter) ?? (q ? "all" : "owing");
  const [counts, result] = await Promise.all([countByFilter(db, ctx), searchAccounts(db, ctx, { q, filter, limit: PAGE })]);
  const showTotals = can(ctx.role, "totals.read");
  const outstanding = showTotals ? (await getMerchantDashboard(db, ctx)).outstandingMinor : null;
  const labels: Record<AccountFilter, string> = {
    owing: `${t("carnet.filterOwing")} · ${counts.owing}`,
    overdue: `${t("carnet.filterOverdue")} · ${counts.overdue}`,
    near_limit: `${t("carnet.filterNearLimit")} · ${counts.nearLimit}`,
    all: `${t("carnet.filterAll")} · ${counts.all}`,
  };
  const href = (f: AccountFilter) => `/m/carnet?filter=${f}${q ? `&q=${encodeURIComponent(q)}` : ""}`;

  if (counts.all === 0) {
    return (
      <>
        <Header title={t("carnet.title")} />
        <EmptyState
          icon="book"
          title={t("empty.carnetTitle")}
          body={t("empty.carnetBody")}
          action={
            <LinkButton href="/m/customers/new">
              <Icon name="userplus" />
              {t("empty.addCustomer")}
            </LinkButton>
          }
        />
      </>
    );
  }

  return (
    <>
      <Header
        title={t("carnet.title")}
        actions={
          <Link className="ib" href="/m/customers/new" aria-label={t("picker.newCustomer")}>
            <Icon name="userplus" size={24} />
          </Link>
        }
      />
      <div className="stack-sm" style={{ padding: "0 16px 12px", gap: 12 }}>
        <form action="/m/carnet" role="search">
          <div className="field">
            <Icon name="search" />
            <input type="search" name="q" defaultValue={q} aria-label={t("picker.search")} placeholder={t("picker.search")} enterKeyHint="search" autoComplete="off" />
            <input type="hidden" name="filter" value={filter} />
          </div>
        </form>
        {outstanding !== null ? (
          <div className="between" style={{ alignItems: "baseline" }}>
            <span className="t2">{t("carnet.owedToYou")}</span>
            <Money minor={outstanding} locale={locale} className="h2" />
          </div>
        ) : null}
        <nav className="chips scroll-x" aria-label={t("carnet.title")}>
          {FILTERS.map((f) => (
            <Link key={f} className="chip" href={href(f)} aria-current={f === filter ? "true" : undefined} replace>
              {labels[f]}
            </Link>
          ))}
        </nav>
        {!q ? <p className="cap" style={{ margin: 0 }}>{t("carnet.sortedBy")}</p> : null}
      </div>
      {result.items.length ? (
        <CarnetList key={`${filter}:${q}`} initial={result.items} nextCursor={result.nextCursor} q={q} filter={filter} />
      ) : (
        <div className="card pad stack-sm" style={{ margin: "0 16px" }}>
          <p className="t2" style={{ margin: 0 }}>
            {q ? t("empty.noResults", { q }) : t("empty.noActivity")}
          </p>
          {q ? (
            <LinkButton href={`/m/customers/new?name=${encodeURIComponent(q)}`} variant="ghost" size="sm">
              <Icon name="userplus" size={20} />
              {t("empty.createFromSearch", { q })}
            </LinkButton>
          ) : null}
        </div>
      )}
    </>
  );
}
