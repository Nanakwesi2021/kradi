import Link from "next/link";
import { Badge } from "@/components/ui/Badge";
import { Header } from "@/components/ui/Header";
import { Icon } from "@/components/ui/Icon";
import { Money } from "@/components/ui/Money";
import { EmptyState } from "@/components/ui/States";
import { getDb } from "@/server/db/client";
import { can } from "@/server/auth/permissions";
import { listShopPayments, type PaymentStatus } from "@/server/domain/payments";
import { getLocale, getT, requireMerchant, pageTitle } from "@/server/page";
import { RefundButton } from "@/features/owner/RefundButton";
import { formatWhen } from "@/lib/dates";
import type { TKey } from "@/i18n/translate";

export const generateMetadata = pageTitle("titles.payments");

const LABEL: Record<PaymentStatus, { key: TKey; tone: "sync" | "pay" | "err" | "neutral" }> = {
  initiated: { key: "payments.statusInitiated", tone: "sync" },
  pending: { key: "payments.statusPending", tone: "sync" },
  processing: { key: "payments.statusProcessing", tone: "sync" },
  succeeded: { key: "payments.statusSucceeded", tone: "pay" },
  failed: { key: "payments.statusFailed", tone: "err" },
  cancelled: { key: "payments.statusCancelled", tone: "neutral" },
  expired: { key: "payments.statusExpired", tone: "neutral" },
  refunded: { key: "payments.statusRefunded", tone: "neutral" },
};

/**
 * Online payments of the shop (Phase 5 §43): each with its own state, never
 * merged into a generic "payment". Cash payments are ledger lines (Activité).
 * Only the owner sees the refund action; the server checks it again.
 */
export default async function ShopPayments() {
  const ctx = await requireMerchant();
  const [t, locale, db] = [await getT(), await getLocale(), await getDb()];
  const items = await listShopPayments(db, ctx);
  const canRefund = can(ctx.role, "payment.refund");
  return (
    <>
      <Header title={t("payments.title")} backHref="/m/more" backLabel={t("common.back")} />
      {items.length === 0 ? (
        <EmptyState icon="card" title={t("payments.empty")} />
      ) : (
        <div className="scroll">
          <div className="list">
            {items.map((p) => {
              const l = LABEL[p.status as PaymentStatus] ?? LABEL.pending;
              return (
                <div key={p.id} className="row static" style={{ alignItems: "flex-start" }}>
                  <span className="ic-c bg-pay">
                    <Icon name="card" size={20} />
                  </span>
                  <div className="grow">
                    <div className="t1">
                      {p.ledgerTransactionId ? <Link href={`/m/tx/${p.ledgerTransactionId}?view=detail`}>{p.accountName}</Link> : p.accountName}
                    </div>
                    <div className="cap">
                      {t("payments.digital")} · {formatWhen(p.createdAt, locale, new Date(), ctx.shop.timezone)}
                    </div>
                    <div className="chips" style={{ marginTop: 4, gap: 4 }}>
                      <Badge tone={l.tone}>{t(l.key)}</Badge>
                      {p.ledgerStatus === "needs_review" ? (
                        <Badge tone="warn" icon="alert">
                          {t("payments.needsReview")}
                        </Badge>
                      ) : null}
                    </div>
                    {p.ledgerStatus === "needs_review" ? (
                      <p className="cap" style={{ margin: "4px 0 0" }}>
                        {t("payments.needsReviewHelp")}
                      </p>
                    ) : null}
                  </div>
                  <div className="end">
                    <Money minor={p.amountMinor} locale={locale} sign="-" className="t1 c-pay" />
                    {canRefund && p.status === "succeeded" ? <RefundButton paymentId={p.id} amountMinor={p.amountMinor} /> : null}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </>
  );
}
