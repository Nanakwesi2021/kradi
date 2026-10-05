import { notFound } from "next/navigation";
import { Badge } from "@/components/ui/Badge";
import { Header } from "@/components/ui/Header";
import { Icon } from "@/components/ui/Icon";
import { BigMoney, Money } from "@/components/ui/Money";
import { getDb } from "@/server/db/client";
import { myTransaction } from "@/server/domain/portal";
import { getLocale, getT, orNotFound, requireActor, pageTitle } from "@/server/page";
import { formatWhen } from "@/lib/dates";
import { uuid } from "@/lib/validation";
import { DisputeButton } from "@/features/portal/DisputeButton";

export const generateMetadata = pageTitle("titles.detail");

/** C04 + C11. */
export default async function CustomerTx({ params }: { params: Promise<{ id: string; txId: string }> }) {
  const actor = await requireActor();
  const p = await params;
  const id = uuid.safeParse(p.id);
  const txId = uuid.safeParse(p.txId);
  if (!id.success || !txId.success) notFound();
  const [t, locale] = [await getT(), await getLocale()];
  const { account, transaction: x, disputed } = await orNotFound(myTransaction(await getDb(), actor, id.data, txId.data));
  const tone = x.type === "credit" ? "credit" : x.type === "payment" ? "pay" : "neutral";
  return (
    <>
      <Header title={t("cust.detailTitle")} backHref={`/c/a/${account.id}/history`} backLabel={t("common.back")} />
      <div className="scroll" style={{ gap: 16 }}>
        <div className="stack-sm" style={{ textAlign: "center", alignItems: "center", padding: "16px 0 4px" }}>
          <Badge tone={tone} icon={x.type === "credit" ? "up" : x.type === "payment" ? "down" : "undo"}>
            {t(`tx.${x.type}`)}
          </Badge>
          <BigMoney minor={x.amountMinor} locale={locale} sign={x.effectMinor >= 0 ? "+" : "-"} className={`amtbig ${tone === "neutral" ? "" : `c-${tone}`}`} />
          <p className="t2" style={{ margin: 0 }}>
            {formatWhen(x.occurredAt, locale)}
          </p>
          {x.reversedById ? <Badge tone="neutral">{t("status.reversed")}</Badge> : null}
          {disputed ? (
            <Badge tone="warn" icon="flag">
              {t("cust.disputed")}
            </Badge>
          ) : null}
        </div>
        <div className="card" style={{ padding: "4px 16px" }}>
          <div className="kv">
            <span className="k">{t("cust.shop")}</span>
            <span>{account.shopName}</span>
          </div>
          {x.note ? (
            <div className="kv">
              <span className="k">{t("cust.items")}</span>
              <span>{x.note}</span>
            </div>
          ) : null}
          {x.actorName ? (
            <div className="kv">
              <span className="k">{t("cust.recordedBy")}</span>
              <span>{x.actorName}</span>
            </div>
          ) : null}
          {/* Intermediate balances inside a correction can be negative for an instant; never shown (D-11). */}
          {x.balanceAfterMinor - x.effectMinor >= 0 ? (
            <div className="kv">
              <span className="k">{t("cust.before")}</span>
              <Money minor={x.balanceAfterMinor - x.effectMinor} locale={locale} />
            </div>
          ) : null}
          {x.balanceAfterMinor >= 0 ? (
            <div className="kv">
              <span style={{ fontWeight: 600 }}>{t("cust.after")}</span>
              <Money minor={x.balanceAfterMinor} locale={locale} className="t1" />
            </div>
          ) : null}
          <div className="kv">
            <span className="k">{t("common.reference")}</span>
            <span className="mono">{x.reference}</span>
          </div>
        </div>
        <p className="cap" style={{ margin: 0, display: "flex", gap: 6 }}>
          <Icon name="shield" size={14} />
          {t("cust.immutable")}
        </p>
      </div>
      {!disputed && x.type !== "reversal" ? <DisputeButton accountId={account.id} transactionId={x.id} /> : null}
    </>
  );
}
