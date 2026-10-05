import { Badge } from "@/components/ui/Badge";
import { Icon } from "@/components/ui/Icon";
import { BigMoney, Money } from "@/components/ui/Money";
import { getDb } from "@/server/db/client";
import { openReceiptLink } from "@/server/domain/receipts";
import { getLocale, getT, pageTitle } from "@/server/page";
import { formatWhen } from "@/lib/dates";

export const generateMetadata = pageTitle("titles.sharedReceipt");
export const dynamic = "force-dynamic";

/**
 * Shared receipt (Phase 5 §42). Opened without an account: the random token
 * is the only key, and an unknown, expired or revoked link all look the
 * same. Shown in the viewer's language (Arabic right to left). No phone
 * number, no history, no other operation.
 */
export default async function SharedReceipt({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const [t, locale] = [await getT(), await getLocale()];
  const opened = await openReceiptLink(await getDb(), token);
  if (!opened) {
    return (
      <main id="main" className="app">
        <div className="center-col" style={{ paddingTop: 80 }}>
          <span className="ic-round bg-neutral">
            <Icon name="lock" size={36} />
          </span>
          <h1 className="h2">{t("receipt.linkExpired")}</h1>
        </div>
      </main>
    );
  }
  const { receipt: r, expiresAt, timezone } = opened;
  const tx = r.transaction;
  const kind = tx.type === "payment" ? "pay" : tx.type === "credit" ? "credit" : "neutral";
  return (
    <main id="main" className="app">
      <div className="scroll" style={{ alignItems: "center", textAlign: "center", gap: 14, paddingTop: 32 }}>
        <p className="cap" style={{ margin: 0 }}>
          {t("receipt.heading")}
        </p>
        <h1 className="h2" style={{ margin: 0 }}>
          {r.shopName}
        </h1>
        <BigMoney minor={tx.amountMinor} locale={locale} sign={tx.effectMinor >= 0 ? "+" : "-"} className={`amtbig ${kind === "neutral" ? "" : `c-${kind}`}`} />
        <div className="card" style={{ width: "100%", padding: "4px 16px", textAlign: "start" }}>
          <div className="kv">
            <span className="k">{t("receipt.customer")}</span>
            <span>{r.customerName}</span>
          </div>
          <div className="kv">
            <span className="k">{t("receipt.operation")}</span>
            <span>{t(`tx.${tx.type}`)}</span>
          </div>
          <div className="kv">
            <span className="k">{t("receipt.date")}</span>
            <span>{formatWhen(tx.postedAt, locale, new Date(), timezone)}</span>
          </div>
          <div className="kv">
            <span className="k">{t("receipt.previousBalance")}</span>
            <Money minor={r.previousBalanceMinor} locale={locale} />
          </div>
          <div className="kv">
            <span style={{ fontWeight: 600 }}>{t("receipt.newBalance")}</span>
            <Money minor={r.newBalanceMinor} locale={locale} className="t1" />
          </div>
          <div className="kv">
            <span className="k">{t("receipt.reference")}</span>
            <span className="mono">{tx.reference}</span>
          </div>
          <div className="kv">
            <span className="k">{t("receipt.status")}</span>
            <Badge tone={tx.status === "reversed" ? "neutral" : "pay"} icon={tx.status === "reversed" ? "undo" : "check"}>
              {tx.status === "reversed" ? t("status.reversed") : r.settled ? t("success.settled") : t("status.posted")}
            </Badge>
          </div>
        </div>
        <p className="cap" style={{ margin: 0 }}>
          {t("receipt.publicNote", { when: formatWhen(expiresAt, locale, new Date(), timezone) })}
        </p>
        <p className="cap" style={{ margin: 0 }}>
          {t("receipt.footer")}
        </p>
      </div>
    </main>
  );
}
