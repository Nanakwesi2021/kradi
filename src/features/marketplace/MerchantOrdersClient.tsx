"use client";

import { useState } from "react";
import { Money } from "@/components/ui/Money";
import { useI18n } from "@/i18n/client";
import type { MarketplaceOrderStatus } from "@/server/db/schema";

export type MarketplaceDisputeReason =
  | "damaged_goods"
  | "missing_items"
  | "wrong_items"
  | "late_delivery"
  | "service_unperformed"
  | "billing_discrepancy"
  | "other";

interface OrderItem {
  id: string;
  orderNumber: string;
  status: MarketplaceOrderStatus;
  paymentStatus: string;
  fulfillmentStatus: string;
  totalMinor: number;
  currency: string;
  deliveryNotes: string | null;
  createdAt: Date;
  providerId: string;
  providerName: string;
  hasReview: boolean;
}

export function MerchantOrdersClient({
  initialOrders,
}: {
  initialOrders: OrderItem[];
}) {
  const { t, locale } = useI18n();
  const [orders, setOrders] = useState(initialOrders);
  const [reviewOrder, setReviewOrder] = useState<OrderItem | null>(null);
  const [disputeOrder, setDisputeOrder] = useState<OrderItem | null>(null);
  const [rating, setRating] = useState(5);
  const [reviewComment, setReviewComment] = useState("");
  const [disputeReason, setDisputeReason] = useState<MarketplaceDisputeReason>("damaged_goods");
  const [disputeClaimMinor, setDisputeClaimMinor] = useState(0);
  const [disputeBody, setDisputeBody] = useState("");
  const [loading, setLoading] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  async function handleReviewSubmit() {
    if (!reviewOrder) return;
    setLoading(true);
    setStatusMessage(null);

    try {
      const res = await fetch("/api/m/marketplace/reviews", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          orderId: reviewOrder.id,
          rating,
          title: `${rating} ★ ${reviewOrder.providerName}`,
          body: reviewComment.trim() || null,
        }),
      });

      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.message ?? t("errors.INTERNAL"));
      }

      setOrders((prev) =>
        prev.map((o) => (o.id === reviewOrder.id ? { ...o, hasReview: true } : o))
      );
      setStatusMessage(t("marketplace.submitReview"));
      setReviewOrder(null);
      setReviewComment("");
    } catch (e: unknown) {
      alert(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }

  async function handleDisputeSubmit() {
    if (!disputeOrder || !disputeBody.trim()) return;
    setLoading(true);
    setStatusMessage(null);

    try {
      const res = await fetch("/api/m/marketplace/disputes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          orderId: disputeOrder.id,
          reason: disputeReason,
          claimAmountMinor: disputeClaimMinor || disputeOrder.totalMinor,
          body: disputeBody.trim(),
        }),
      });

      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.message ?? t("errors.INTERNAL"));
      }

      const d = await res.json();
      setOrders((prev) =>
        prev.map((o) => (o.id === disputeOrder.id ? { ...o, status: "disputed" } : o))
      );
      setStatusMessage(`${t("marketplace.reportDispute")}: ${d.reference}`);
      setDisputeOrder(null);
      setDisputeBody("");
    } catch (e: unknown) {
      alert(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="scroll" style={{ gap: 14 }}>
      {statusMessage ? (
        <div className="card pad" style={{ backgroundColor: "var(--bg-accent, #e6f4ea)", color: "var(--color-success, #137333)" }}>
          {statusMessage}
        </div>
      ) : null}

      <div className="list" style={{ gap: 12 }}>
        {orders.map((o) => (
          <div key={o.id} className="card pad" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
              <div>
                <span className={`badge ${o.status === "completed" ? "bg-accent" : o.status === "disputed" ? "bg-warn" : "bg-neutral"}`}>
                  {o.status}
                </span>
                <h3 className="h3" style={{ margin: "4px 0 0" }}>{o.orderNumber}</h3>
                <div className="cap">{t("marketplace.providerHeader")}: {o.providerName}</div>
              </div>

              <div style={{ textAlign: "right" }}>
                <div className="h3" style={{ color: "var(--accent)" }}>
                  <Money minor={o.totalMinor} locale={locale} />
                </div>
                <div className="cap">{o.paymentStatus}</div>
              </div>
            </div>

            {o.deliveryNotes ? (
              <div className="cap" style={{ color: "var(--muted)" }}>
                {o.deliveryNotes}
              </div>
            ) : null}

            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 8 }}>
              {o.status === "completed" && !o.hasReview ? (
                <button
                  className="btn b-outline sm"
                  onClick={() => {
                    setReviewOrder(o);
                    setRating(5);
                  }}
                >
                  {t("marketplace.leaveReview")}
                </button>
              ) : null}

              {o.status !== "cancelled" && o.status !== "disputed" ? (
                <button
                  className="btn b-ghost sm"
                  style={{ color: "var(--warn)" }}
                  onClick={() => {
                    setDisputeOrder(o);
                    setDisputeClaimMinor(o.totalMinor);
                  }}
                >
                  {t("marketplace.reportDispute")}
                </button>
              ) : null}
            </div>
          </div>
        ))}

        {orders.length === 0 ? (
          <div className="card pad" style={{ textAlign: "center", padding: "32px 16px" }}>
            <div className="cap">{t("marketplace.noOrdersYet")}</div>
          </div>
        ) : null}
      </div>

      {/* Modal Review */}
      {reviewOrder ? (
        <div className="modal-backdrop" style={{ position: "fixed", inset: 0, backgroundColor: "rgba(0,0,0,0.5)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 100 }}>
          <div className="card pad" style={{ width: 400, maxWidth: "90%", backgroundColor: "var(--bg-card, #fff)" }}>
            <h3 className="h3">{reviewOrder.providerName}</h3>
            <p className="cap">{reviewOrder.orderNumber}</p>

            <div style={{ marginTop: 14 }}>
              <label className="lbl">{t("marketplace.rating")}</label>
              <div style={{ display: "flex", gap: 10, marginTop: 4 }}>
                {[1, 2, 3, 4, 5].map((star) => (
                  <button
                    key={star}
                    type="button"
                    className={`btn ${rating >= star ? "b-pri" : "b-ghost"} sm`}
                    onClick={() => setRating(star)}
                    style={{ fontSize: 16 }}
                  >
                    ★ {star}
                  </button>
                ))}
              </div>
            </div>

            <div style={{ marginTop: 12 }}>
              <label className="lbl">{t("marketplace.yourComment")}</label>
              <textarea
                className="inp"
                rows={3}
                placeholder={t("marketplace.commentPlaceholder")}
                value={reviewComment}
                onChange={(e) => setReviewComment(e.target.value)}
                style={{ width: "100%" }}
              />
            </div>

            <div style={{ display: "flex", gap: 10, justifyContent: "flex-end", marginTop: 18 }}>
              <button className="btn b-ghost" onClick={() => setReviewOrder(null)}>
                {t("common.cancel")}
              </button>
              <button className="btn b-pri" disabled={loading} onClick={handleReviewSubmit}>
                {loading ? t("marketplace.submitting") : t("marketplace.submitReview")}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Modal Dispute */}
      {disputeOrder ? (
        <div className="modal-backdrop" style={{ position: "fixed", inset: 0, backgroundColor: "rgba(0,0,0,0.5)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 100 }}>
          <div className="card pad" style={{ width: 420, maxWidth: "90%", backgroundColor: "var(--bg-card, #fff)" }}>
            <h3 className="h3">{t("marketplace.reportDispute")}</h3>
            <p className="cap">{disputeOrder.orderNumber} · {disputeOrder.providerName}</p>

            <div style={{ marginTop: 14 }}>
              <label className="lbl">{t("marketplace.disputeReason")}</label>
              <select
                className="inp"
                value={disputeReason}
                onChange={(e) => setDisputeReason(e.target.value as MarketplaceDisputeReason)}
                style={{ width: "100%" }}
              >
                <option value="damaged_goods">{t("marketplace.disputeReasonDamaged")}</option>
                <option value="missing_items">{t("marketplace.disputeReasonMissing")}</option>
                <option value="wrong_items">{t("marketplace.disputeReasonWrong")}</option>
                <option value="late_delivery">{t("marketplace.disputeReasonDelay")}</option>
                <option value="service_unperformed">{t("marketplace.disputeReasonUnperformed")}</option>
                <option value="billing_discrepancy">{t("marketplace.disputeReasonBilling")}</option>
                <option value="other">{t("marketplace.disputeReasonOther")}</option>
              </select>
            </div>

            <div style={{ marginTop: 12 }}>
              <label className="lbl">{t("marketplace.disputeDescription")}</label>
              <textarea
                className="inp"
                rows={3}
                placeholder={t("marketplace.disputeDescriptionPlaceholder")}
                value={disputeBody}
                onChange={(e) => setDisputeBody(e.target.value)}
                style={{ width: "100%" }}
              />
            </div>

            <div style={{ display: "flex", gap: 10, justifyContent: "flex-end", marginTop: 18 }}>
              <button className="btn b-ghost" onClick={() => setDisputeOrder(null)}>
                {t("common.cancel")}
              </button>
              <button className="btn b-pri" disabled={loading || !disputeBody.trim()} onClick={handleDisputeSubmit}>
                {loading ? t("marketplace.submitting") : t("marketplace.submitDispute")}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
