import Link from "next/link";
import { notFound } from "next/navigation";
import { LinkButton } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { LimitBar } from "@/components/ui/LimitBar";
import { BigMoney } from "@/components/ui/Money";
import { TxRow } from "@/components/ui/Rows";
import { getDb } from "@/server/db/client";
import { myLatestPayment, myLedger, requireOwnAccount } from "@/server/domain/portal";
import { Badge } from "@/components/ui/Badge";
import { formatMoney } from "@/lib/money";
import { getLocale, getT, orNotFound, requireActor, pageTitle } from "@/server/page";
import { formatWhen } from "@/lib/dates";
import { uuid } from "@/lib/validation";

export const generateMetadata = pageTitle("titles.myAccount");

/** C02: "Vous devez" first, then Payer, then the last lines. No accounting words. */
export default async function CustomerAccount({ params }: { params: Promise<{ id: string }> }) {
  const actor = await requireActor();
  const id = uuid.safeParse((await params).id);
  if (!id.success) notFound();
  const [t, locale, db] = [await getT(), await getLocale(), await getDb()];
  const a = await orNotFound(requireOwnAccount(db, actor, id.data));
  const [recent, lastPayment] = await Promise.all([myLedger(db, actor, a.id, { limit: 3 }), myLatestPayment(db, actor, a.id)]);
  const atLimit = a.creditLimitMinor !== null && a.creditLimitMinor > 0 && a.balanceMinor >= a.creditLimitMinor;
  return (
    <>
      <header className="top pad-start">
        <div className="grow">
          <div className="cap">
            {t("cust.hello")} {a.name.split(" ")[0]}
          </div>
          <h1 className="title" style={{ padding: 0, fontSize: 18 }}>
            {a.shopName}
          </h1>
        </div>
        <Link className="ib" href={`/c/a/${a.id}/qr`} aria-label={t("cust.myQr")}>
          <Icon name="qr" size={24} />
        </Link>
        <Link className="ib" href="/c/profile" aria-label={t("cust.profile")}>
          <Icon name="user" size={24} />
        </Link>
      </header>
      <div className="scroll" style={{ gap: 14 }}>
        <div className="card pad stack-sm" style={{ gap: 10 }}>
          <span className="t2" style={{ fontWeight: 600, color: "var(--ink)" }}>
            {t("cust.youOwe")}
          </span>
          <BigMoney minor={a.balanceMinor} locale={locale} />
          {a.balanceMinor === 0 ? (
            <Badge tone="pay" icon="check">
              {t("cust.nothingOwed")}
            </Badge>
          ) : null}
          <LimitBar balanceMinor={a.balanceMinor} limitMinor={a.creditLimitMinor} locale={locale} />
          {atLimit ? (
            <p className="banner bg-warn rounded" role="status" style={{ margin: 0 }}>
              <Icon name="alert" size={20} />
              {t("cust.limitReached", { shop: a.shopName })}
            </p>
          ) : null}
          {a.status === "suspended" ? (
            <p className="banner bg-neutral rounded" role="status" style={{ margin: 0 }}>
              <Icon name="pause" size={20} />
              {t("cust.restricted")}
            </p>
          ) : null}
          <p className="t2" style={{ margin: 0 }}>
            {lastPayment
              ? t("cust.lastPayment", { amount: formatMoney(lastPayment.amountMinor, locale), when: formatWhen(lastPayment.postedAt, locale).toLowerCase() })
              : t("cust.noPayment")}
          </p>
          <p className="cap" style={{ margin: 0 }}>
            {t("cust.updatedAt", { when: formatWhen(a.updatedAt, locale).toLowerCase() })}
          </p>
        </div>
        {a.balanceMinor > 0 ? <LinkButton href={`/c/a/${a.id}/pay`}>{t("cust.pay")}</LinkButton> : null}
        <div className="between">
          <h2 className="sec">{t("cust.recent")}</h2>
          <Link className="cap" href={`/c/a/${a.id}/history`}>
            {t("common.seeAll")}
          </Link>
        </div>
        {recent.items.length ? (
          <div className="list">
            {recent.items.map((x) => (
              <TxRow key={x.id} tx={x} locale={locale} showDay afterLabel="customer" href={`/c/a/${a.id}/tx/${x.id}`} />
            ))}
          </div>
        ) : (
          <p className="card pad t2" style={{ margin: 0 }}>
            {t("empty.noHistory")}
          </p>
        )}
      </div>
    </>
  );
}
