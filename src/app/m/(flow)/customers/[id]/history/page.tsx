import Link from "next/link";
import { notFound } from "next/navigation";
import { Header } from "@/components/ui/Header";
import { Money } from "@/components/ui/Money";
import { getDb } from "@/server/db/client";
import { can } from "@/server/auth/permissions";
import { getAccount } from "@/server/domain/customers";
import { getTransaction, listAccountLedger, type LedgerFilter } from "@/server/domain/ledger";
import { getLocale, getT, orNotFound, requireMerchant, pageTitle } from "@/server/page";
import { LedgerList } from "@/features/customers/LedgerList";
import { uuid } from "@/lib/validation";

export const generateMetadata = pageTitle("titles.history");

const FILTERS: LedgerFilter[] = ["all", "credits", "payments"];

export default async function History({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ filter?: string; correct?: string }>;
}) {
  const ctx = await requireMerchant();
  const id = uuid.safeParse((await params).id);
  if (!id.success) notFound();
  const sp = await searchParams;
  const filter = FILTERS.find((f) => f === sp.filter) ?? "all";
  const [t, locale, db] = [await getT(), await getLocale(), await getDb()];
  const a = await orNotFound(getAccount(db, ctx, id.data));
  const page = await listAccountLedger(db, { shopId: ctx.shop.id, accountId: a.id }, { filter });
  const correct = uuid.safeParse(sp.correct);
  // The line to correct may be older than the first page: load it directly (shop-scoped, same account only).
  const target = correct.success ? await getTransaction(db, ctx.shop.id, correct.data).catch(() => null) : null;
  const tabs: { f: LedgerFilter; label: string }[] = [
    { f: "all", label: t("history.all") },
    { f: "credits", label: t("history.credits") },
    { f: "payments", label: t("history.payments") },
  ];
  return (
    <>
      <Header title={t("history.title", { name: a.name })} backHref={`/m/customers/${a.id}`} backLabel={t("common.back")} />
      <div className="stack-sm" style={{ padding: "0 16px 8px", gap: 10 }}>
        <nav className="seg" aria-label={t("customer.history")}>
          {tabs.map((x) => (
            <Link key={x.f} href={`/m/customers/${a.id}/history${x.f === "all" ? "" : `?filter=${x.f}`}`} aria-current={x.f === filter ? "page" : undefined} replace>
              {x.label}
            </Link>
          ))}
        </nav>
        <div className="between">
          <span className="t2">{t("history.currentBalance")}</span>
          <Money minor={a.balanceMinor} locale={locale} className="t1" />
        </div>
      </div>
      <LedgerList
        key={filter}
        accountId={a.id}
        initial={page}
        filter={filter}
        canReverse={can(ctx.role, "tx.reverse")}
        currentBalanceMinor={a.balanceMinor}
        correctionTarget={target && target.accountId === a.id && !target.reversedById && (target.type === "credit" || target.type === "payment") ? target : null}
      />
    </>
  );
}
