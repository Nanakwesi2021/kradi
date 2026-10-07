import Link from "next/link";
import { Header } from "@/components/ui/Header";
import { Forbidden } from "@/components/ui/Forbidden";
import { Money } from "@/components/ui/Money";
import { getLocale, getT, pageTitle } from "@/server/page";
import { can } from "@/server/auth/permissions";
import { commercePage } from "@/server/commerce/page";
import { listSales } from "@/server/commerce/sales";
import type { TKey } from "@/i18n/translate";
import { formatWhen } from "@/lib/dates";

export const generateMetadata = pageTitle("com.salesHistory");
export const dynamic = "force-dynamic";

export default async function SalesPage() {
  const { ctx, db, allowed: pos } = await commercePage("pos");
  const [t, locale] = [await getT(), await getLocale()];
  const allowed = pos && can(ctx.role, "sale.create");
  if (!allowed) return <Forbidden title={t("com.notActiveTitle")} body={t("com.notActiveBody")} backHref="/m/more/commerce" backLabel={t("common.back")} />;
  const items = await listSales(db, ctx, { limit: 50 });
  return (
    <>
      <Header title={t("com.salesHistory")} backHref="/m/more/commerce" backLabel={t("common.back")} />
      <div className="scroll" style={{ gap: 14 }}>
        <div className="list">
          {items.length ? (
            items.map((s) => (
              <Link key={s.id} className="row" href={`/m/more/commerce/sales/${s.id}`}>
                <div className="grow">
                  <div className="t1">
                    <bdi dir="ltr">{s.receiptNumber}</bdi>
                    {s.customerName ? <> · {s.customerName}</> : null}
                  </div>
                  <div className="cap">
                    {t(`com.ss_${s.status}` as TKey)} · {formatWhen(s.createdAt, locale, new Date(), ctx.shop.timezone)}
                  </div>
                </div>
                <Money minor={s.totalMinor} locale={locale} />
              </Link>
            ))
          ) : (
            <div className="row cap">{t("com.noSales")}</div>
          )}
        </div>
      </div>
    </>
  );
}
