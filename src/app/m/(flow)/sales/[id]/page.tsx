import { notFound } from "next/navigation";
import { LinkButton } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { BigMoney } from "@/components/ui/Money";
import { getDb } from "@/server/db/client";
import { getCashSale } from "@/server/domain/ledger";
import { getLocale, getT, orNotFound, requireMerchant, pageTitle } from "@/server/page";
import { uuid } from "@/lib/validation";

export const generateMetadata = pageTitle("titles.cashSale");

export default async function CashSaleDone({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireMerchant();
  const id = uuid.safeParse((await params).id);
  if (!id.success) notFound();
  const [t, locale] = [await getT(), await getLocale()];
  const sale = await orNotFound(getCashSale(await getDb(), ctx, id.data));
  return (
    <>
      <div className="center-col" style={{ justifyContent: "flex-start", paddingTop: 96 }} role="status">
        <span className="ic-round bg-neutral">
          <Icon name="check" size={40} stroke={2.6} />
        </span>
        <h1 className="h1">{t("sale.cashDoneTitle")}</h1>
        <BigMoney minor={sale.amountMinor} locale={locale} />
        <p className="t2" style={{ margin: 0 }}>
          {t("sale.cashDoneBody")}
        </p>
      </div>
      <div className="foot">
        <LinkButton href="/m/sale">{t("sale.newSale")}</LinkButton>
        <LinkButton href="/m" variant="ghost">
          {t("nav.home")}
        </LinkButton>
      </div>
    </>
  );
}
