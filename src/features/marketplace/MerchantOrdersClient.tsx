"use client";

import { useState } from "react";
import { Money } from "@/components/ui/Money";
import type { MarketplaceOrderStatus } from "@/server/db/schema";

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
  const [orders, setOrders] = useState(initialOrders);
  const [reviewOrder, setReviewOrder] = useState<OrderItem | null>(null);
  const [disputeOrder, setDisputeOrder] = useState<OrderItem | null>(null);
  const [rating, setRating] = useState(5);
  const [reviewComment, setReviewComment] = useState("");
  const [disputeReason, setDisputeReason] = useState<any>("damaged_goods");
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
          title: `${rating} étoiles pour ${reviewOrder.providerName}`,
          body: reviewComment.trim() || null,
        }),
      });

      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.message ?? "Erreur lors du dépôt de l'avis");
      }

      setOrders((prev) =>
        prev.map((o) => (o.id === reviewOrder.id ? { ...o, hasReview: true } : o))
      );
      setStatusMessage("Merci pour votre avis vérifié !");
      setReviewOrder(null);
      setReviewComment("");
    } catch (e: any) {
      alert(e.message);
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
        throw new Error(err.message ?? "Erreur lors de l'ouverture du litige");
      }

      const d = await res.json();
      setOrders((prev) =>
        prev.map((o) => (o.id === disputeOrder.id ? { ...o, status: "disputed" } : o))
      );
      setStatusMessage(`Litige ouvert (Réf: ${d.reference}). L'équipe support KREDI prend en charge votre dossier.`);
      setDisputeOrder(null);
      setDisputeBody("");
    } catch (e: any) {
      alert(e.message);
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
                <div className="cap">Fournisseur: {o.providerName}</div>
              </div>

              <div style={{ textAlign: "right" }}>
                <div className="h3" style={{ color: "var(--accent)" }}>
                  <Money minor={o.totalMinor} />
                </div>
                <div className="cap">Paiement: {o.paymentStatus}</div>
              </div>
            </div>

            {o.deliveryNotes ? (
              <div className="cap" style={{ color: "var(--muted)" }}>
                Notes: {o.deliveryNotes}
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
                  ★ Laisser un avis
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
                  Signaler un litige
                </button>
              ) : null}
            </div>
          </div>
        ))}

        {orders.length === 0 ? (
          <div className="card pad" style={{ textAlign: "center", padding: "32px 16px" }}>
            <div className="cap">Aucune commande marketplace passée pour le moment.</div>
          </div>
        ) : null}
      </div>

      {/* Modal Avis */}
      {reviewOrder ? (
        <div className="modal-backdrop" style={{ position: "fixed", inset: 0, backgroundColor: "rgba(0,0,0,0.5)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 100 }}>
          <div className="card pad" style={{ width: 400, maxWidth: "90%", backgroundColor: "var(--bg-card, #fff)" }}>
            <h3 className="h3">Évaluer {reviewOrder.providerName}</h3>
            <p className="cap">Commande: {reviewOrder.orderNumber}</p>

            <div style={{ marginTop: 14 }}>
              <label className="lbl">Note</label>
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
              <label className="lbl">Votre commentaire</label>
              <textarea
                className="inp"
                rows={3}
                placeholder="Qualité de la marchandise, respect des délais de livraison..."
                value={reviewComment}
                onChange={(e) => setReviewComment(e.target.value)}
                style={{ width: "100%" }}
              />
            </div>

            <div style={{ display: "flex", gap: 10, justifyContent: "flex-end", marginTop: 18 }}>
              <button className="btn b-ghost" onClick={() => setReviewOrder(null)}>
                Annuler
              </button>
              <button className="btn b-pri" disabled={loading} onClick={handleReviewSubmit}>
                {loading ? "Envoi..." : "Publier l'avis"}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Modal Litige */}
      {disputeOrder ? (
        <div className="modal-backdrop" style={{ position: "fixed", inset: 0, backgroundColor: "rgba(0,0,0,0.5)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 100 }}>
          <div className="card pad" style={{ width: 420, maxWidth: "90%", backgroundColor: "var(--bg-card, #fff)" }}>
            <h3 className="h3">Signaler un litige</h3>
            <p className="cap">Commande {disputeOrder.orderNumber} · Fournisseur {disputeOrder.providerName}</p>

            <div style={{ marginTop: 14 }}>
              <label className="lbl">Motif du litige</label>
              <select
                className="inp"
                value={disputeReason}
                onChange={(e) => setDisputeReason(e.target.value)}
                style={{ width: "100%" }}
              >
                <option value="damaged_goods">Marchandise endommagée / détrempée</option>
                <option value="missing_items">Articles manquants dans le colis</option>
                <option value="wrong_items">Mauvais produit livré</option>
                <option value="late_delivery">Retard de livraison excessif</option>
                <option value="service_unperformed">Prestation non réalisée</option>
                <option value="billing_discrepancy">Erreur de facturation ou prix</option>
                <option value="other">Autre réclamation</option>
              </select>
            </div>

            <div style={{ marginTop: 12 }}>
              <label className="lbl">Description du problème</label>
              <textarea
                className="inp"
                rows={3}
                placeholder="Expliquez précisément l'anomalie constatée à la réception..."
                value={disputeBody}
                onChange={(e) => setDisputeBody(e.target.value)}
                style={{ width: "100%" }}
              />
            </div>

            <div style={{ display: "flex", gap: 10, justifyContent: "flex-end", marginTop: 18 }}>
              <button className="btn b-ghost" onClick={() => setDisputeOrder(null)}>
                Annuler
              </button>
              <button className="btn b-pri" disabled={loading || !disputeBody.trim()} onClick={handleDisputeSubmit}>
                {loading ? "Enregistrement..." : "Transmettre au support"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
