import Link from "next/link";
import { getDb } from "@/server/db/client";
import { adminPage, plain } from "@/server/admin/page";
import { globalSearch } from "@/server/admin/search";
import { pageTitle } from "@/server/page";
import type { TKey } from "@/i18n/translate";
import { AdminForbidden } from "@/features/admin/Forbidden";
import { FilterForm, Section } from "@/features/admin/ui";
import { Ref } from "@/features/admin/format";

export const generateMetadata = pageTitle("titles.admin");
export const dynamic = "force-dynamic";

type Any = Record<string, string | number | null>;
const LINK: Record<string, (r: Any) => { href: string; text: string }> = {
  merchants: (r) => ({ href: `/admin/merchants/${r.id}`, text: `${r.reference} · ${r.businessName}` }),
  customers: (r) => ({ href: `/admin/customers/${r.id}`, text: `${r.reference} · ${r.name} · ${r.shopName}` }),
  transactions: (r) => ({ href: `/admin/transactions/${r.id}`, text: `${r.reference}` }),
  payments: (r) => ({ href: `/admin/payments?q=${r.id}`, text: `${r.providerReference ?? r.id}` }),
  cases: (r) => ({ href: `/admin/support/${r.id}`, text: `${r.reference} · ${r.subject}` }),
  syncOperations: (r) => ({ href: `/admin/sync?operationId=${r.operationId}`, text: `${r.operationId} · ${r.kind}` }),
};

/** Unified search (§46–47): only the sections this role may see are searched at all. */
export default async function Search({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { allowed, t, actor } = await adminPage();
  if (!allowed || !actor) return <AdminForbidden t={t} />;
  const q = plain(await searchParams).q ?? "";
  const r = q ? await globalSearch(await getDb(), actor, q) : null;
  return (
    <>
      <h1 className="h1">{t("admin.navSearch")}</h1>
      <FilterForm label={t("admin.navSearch")} submit={t("admin.search")} reset={t("admin.reset")} resetHref="/admin/search" fields={[{ name: "q", label: t("admin.searchHint"), type: "text", value: q }]} />
      {r ? (
        Object.keys(r.sections).length === 0 ? (
          <p className="cap">{t("admin.searchNothingAllowed")}</p>
        ) : (
          Object.entries(r.sections).map(([k, rows]) => (
            <Section key={k} title={t(`admin.section_${k}` as TKey)} id={`s-${k}`}>
              {(rows as Any[]).length ? (
                <ul className="list" style={{ listStyle: "none", margin: 0, padding: 0 }}>
                  {(rows as Any[]).map((row) => {
                    const l = LINK[k]!(row);
                    return (
                      <li key={String(row.id)} className="row static">
                        <Link href={l.href}>
                          <Ref>{l.text}</Ref>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="cap">{t("admin.emptyList")}</p>
              )}
            </Section>
          ))
        )
      ) : null}
    </>
  );
}
