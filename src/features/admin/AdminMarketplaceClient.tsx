"use client";

import { useState } from "react";
import { Money } from "@/components/ui/Money";
import type { ProviderStatus, DisputeStatus } from "@/server/db/schema";

interface ProviderRow {
  id: string;
  name: string;
  categoryCodes: string[];
  phone: string;
  email: string;
  ice: string | null;
  businessRegistration: string | null;
  status: ProviderStatus;
  verificationTier: string;
  ratingAvg: number;
  ratingCount: number;
  orderCount: number;
  createdAt: Date;
}

interface DisputeRow {
  id: string;
  reference: string;
  orderId: string;
  orderNumber: string;
  providerName: string;
  reason: string;
  claimAmountMinor: number;
  status: DisputeStatus;
  createdAt: Date;
}

export function AdminMarketplaceClient({
  providers: initialProviders,
  disputes: initialDisputes,
}: {
  providers: ProviderRow[];
  disputes: DisputeRow[];
}) {
  const [tab, setTab] = useState<"providers" | "disputes">("providers");
  const [providers, setProviders] = useState(initialProviders);
  const [disputes, setDisputes] = useState(initialDisputes);
  const [loading, setLoading] = useState(false);
  const [actionMessage, setActionMessage] = useState<string | null>(null);

  // Verification modal state
  const [verifyTarget, setVerifyTarget] = useState<ProviderRow | null>(null);
  const [verifyStatus, setVerifyStatus] = useState<ProviderStatus>("verified");
  const [verifyTier, setVerifyTier] = useState<"basic" | "standard" | "certified">("standard");
  const [verifyNotes, setVerifyNotes] = useState("");

  // Dispute modal state
  const [disputeTarget, setDisputeTarget] = useState<DisputeRow | null>(null);
  const [disputeAction, setDisputeAction] = useState<"refund_full" | "refund_partial" | "rejected" | "mutual_agreement">("refund_partial");
  const [disputeResolution, setDisputeResolution] = useState("");

  async function handleVerifySubmit() {
    if (!verifyTarget || !verifyNotes.trim()) return;
    setLoading(true);
    setActionMessage(null);

    try {
      const res = await fetch(`/api/admin/marketplace/providers/${verifyTarget.id}/verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          toStatus: verifyStatus,
          tier: verifyTier,
          notes: verifyNotes.trim(),
          documentsVerified: ["RC", "ICE"],
        }),
      });

      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.message ?? "Erreur lors de la mise à jour");
      }

      setProviders((prev) =>
        prev.map((p) =>
          p.id === verifyTarget.id
            ? { ...p, status: verifyStatus, verificationTier: verifyTier }
            : p
        )
      );

      setActionMessage(`Fournisseur "${verifyTarget.name}" mis à jour avec statut: ${verifyStatus}`);
      setVerifyTarget(null);
      setVerifyNotes("");
    } catch (e: any) {
      alert(e.message);
    } finally {
      setLoading(false);
    }
  }

  async function handleDisputeSubmit() {
    if (!disputeTarget || !disputeResolution.trim()) return;
    setLoading(true);
    setActionMessage(null);

    try {
      const res = await fetch(`/api/admin/marketplace/disputes/${disputeTarget.id}/resolve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: disputeAction === "rejected" ? "rejected" : "resolved",
          resolutionAction: disputeAction,
          resolution: disputeResolution.trim(),
          resolvedAmountMinor: disputeTarget.claimAmountMinor,
        }),
      });

      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.message ?? "Erreur lors de la résolution");
      }

      setDisputes((prev) =>
        prev.map((d) =>
          d.id === disputeTarget.id
            ? { ...d, status: disputeAction === "rejected" ? "rejected" : "resolved" }
            : d
        )
      );

      setActionMessage(`Litige ${disputeTarget.reference} résolu avec succès.`);
      setDisputeTarget(null);
      setDisputeResolution("");
    } catch (e: any) {
      alert(e.message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div style={{ marginTop: 24 }}>
      {actionMessage ? (
        <div className="card pad" style={{ marginBottom: 16, backgroundColor: "var(--bg-accent, #e6f4ea)", color: "var(--color-success, #137333)" }}>
          {actionMessage}
        </div>
      ) : null}

      <div style={{ display: "flex", gap: 10, borderBottom: "1px solid var(--border)", paddingBottom: 10 }}>
        <button
          className={`btn ${tab === "providers" ? "b-pri" : "b-ghost"} sm`}
          onClick={() => setTab("providers")}
        >
          Dossiers Fournisseurs ({providers.length})
        </button>
        <button
          className={`btn ${tab === "disputes" ? "b-pri" : "b-ghost"} sm`}
          onClick={() => setTab("disputes")}
        >
          Médiation Litiges ({disputes.filter((d) => d.status === "open").length})
        </button>
      </div>

      {tab === "providers" ? (
        <div className="card" style={{ marginTop: 16, overflowX: "auto" }}>
          <table className="tbl" style={{ width: "100%", textAlign: "left" }}>
            <thead>
              <tr>
                <th>Prestataire / Entreprise</th>
                <th>Catégories</th>
                <th>RC / ICE</th>
                <th>Statut</th>
                <th>Niveau</th>
                <th>Commandes</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {providers.map((p) => (
                <tr key={p.id}>
                  <td>
                    <strong>{p.name}</strong>
                    <div className="cap">{p.phone} · {p.email}</div>
                  </td>
                  <td>
                    {p.categoryCodes.map((c) => (
                      <span key={c} className="badge bg-neutral" style={{ marginRight: 4 }}>
                        {c}
                      </span>
                    ))}
                  </td>
                  <td>
                    <div className="t3">ICE: {p.ice ?? "Non renseigné"}</div>
                    <div className="cap">RC: {p.businessRegistration ?? "—"}</div>
                  </td>
                  <td>
                    <span className={`badge ${p.status === "active" ? "bg-accent" : p.status === "verified" ? "bg-info" : "bg-neutral"}`}>
                      {p.status}
                    </span>
                  </td>
                  <td>
                    <span className="badge bg-neutral">{p.verificationTier}</span>
                  </td>
                  <td>{p.orderCount}</td>
                  <td>
                    <button
                      className="btn b-outline sm"
                      onClick={() => {
                        setVerifyTarget(p);
                        setVerifyStatus(p.status === "applied" ? "verified" : "active");
                      }}
                    >
                      Arbitrer / Modifier
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="card" style={{ marginTop: 16, overflowX: "auto" }}>
          <table className="tbl" style={{ width: "100%", textAlign: "left" }}>
            <thead>
              <tr>
                <th>Réf. Litige</th>
                <th>Commande</th>
                <th>Fournisseur</th>
                <th>Motif</th>
                <th>Montant Réclamé</th>
                <th>Statut</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {disputes.map((d) => (
                <tr key={d.id}>
                  <td><strong>{d.reference}</strong></td>
                  <td>{d.orderNumber}</td>
                  <td>{d.providerName}</td>
                  <td><span className="badge bg-warn">{d.reason}</span></td>
                  <td><Money minor={d.claimAmountMinor} /></td>
                  <td>
                    <span className={`badge ${d.status === "resolved" ? "bg-accent" : d.status === "open" ? "bg-warn" : "bg-neutral"}`}>
                      {d.status}
                    </span>
                  </td>
                  <td>
                    {d.status === "open" ? (
                      <button
                        className="btn b-pri sm"
                        onClick={() => setDisputeTarget(d)}
                      >
                        Résoudre
                      </button>
                    ) : (
                      <span className="cap">Clôturé</span>
                    )}
                  </td>
                </tr>
              ))}
              {disputes.length === 0 ? (
                <tr>
                  <td colSpan={7} style={{ textAlign: "center", padding: 24 }} className="cap">
                    Aucun litige marketplace en cours.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      )}

      {/* Modal Fournisseur Verification */}
      {verifyTarget ? (
        <div className="modal-backdrop" style={{ position: "fixed", inset: 0, backgroundColor: "rgba(0,0,0,0.5)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 100 }}>
          <div className="card pad" style={{ width: 440, maxWidth: "90%", backgroundColor: "var(--bg-card, #fff)" }}>
            <h3 className="h3">Vérification de {verifyTarget.name}</h3>
            <p className="cap">Mise à jour auditable du statut marketplace.</p>

            <div style={{ marginTop: 14 }}>
              <label className="lbl">Nouveau statut</label>
              <select
                className="inp"
                value={verifyStatus}
                onChange={(e) => setVerifyStatus(e.target.value as ProviderStatus)}
                style={{ width: "100%" }}
              >
                <option value="under_review">En cours d'examen (under_review)</option>
                <option value="verified">Vérifié (verified)</option>
                <option value="active">Actif & Visible (active)</option>
                <option value="suspended">Suspendu (suspended)</option>
                <option value="revoked">Révoqué (revoked)</option>
              </select>
            </div>

            <div style={{ marginTop: 14 }}>
              <label className="lbl">Niveau de vérification</label>
              <select
                className="inp"
                value={verifyTier}
                onChange={(e) => setVerifyTier(e.target.value as any)}
                style={{ width: "100%" }}
              >
                <option value="basic">Basique (déclaratif)</option>
                <option value="standard">Standard (RC + ICE vérifiés)</option>
                <option value="certified">Certifié (Contrôle complet + audit)</option>
              </select>
            </div>

            <div style={{ marginTop: 14 }}>
              <label className="lbl">Notes d'audit obligatoires</label>
              <textarea
                className="inp"
                rows={3}
                placeholder="Explication de la décision, références des documents vérifiés..."
                value={verifyNotes}
                onChange={(e) => setVerifyNotes(e.target.value)}
                style={{ width: "100%" }}
              />
            </div>

            <div style={{ display: "flex", gap: 10, justifyContent: "flex-end", marginTop: 18 }}>
              <button className="btn b-ghost" onClick={() => setVerifyTarget(null)}>
                Annuler
              </button>
              <button className="btn b-pri" disabled={loading || !verifyNotes.trim()} onClick={handleVerifySubmit}>
                {loading ? "Enregistrement..." : "Confirmer la décision"}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Modal Résolution Litige */}
      {disputeTarget ? (
        <div className="modal-backdrop" style={{ position: "fixed", inset: 0, backgroundColor: "rgba(0,0,0,0.5)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 100 }}>
          <div className="card pad" style={{ width: 440, maxWidth: "90%", backgroundColor: "var(--bg-card, #fff)" }}>
            <h3 className="h3">Résolution du litige {disputeTarget.reference}</h3>
            <p className="cap">Commande: {disputeTarget.orderNumber} · Montant: <Money minor={disputeTarget.claimAmountMinor} /></p>

            <div style={{ marginTop: 14 }}>
              <label className="lbl">Décision d'arbitrage</label>
              <select
                className="inp"
                value={disputeAction}
                onChange={(e) => setDisputeAction(e.target.value as any)}
                style={{ width: "100%" }}
              >
                <option value="refund_partial">Remboursement partiel validé</option>
                <option value="refund_full">Remboursement intégral validé</option>
                <option value="mutual_agreement">Accord amiable trouvé</option>
                <option value="rejected">Rejet de la réclamation</option>
              </select>
            </div>

            <div style={{ marginTop: 14 }}>
              <label className="lbl">Motif de la décision</label>
              <textarea
                className="inp"
                rows={3}
                placeholder="Détails de l'arbitrage rendu par l'administrateur..."
                value={disputeResolution}
                onChange={(e) => setDisputeResolution(e.target.value)}
                style={{ width: "100%" }}
              />
            </div>

            <div style={{ display: "flex", gap: 10, justifyContent: "flex-end", marginTop: 18 }}>
              <button className="btn b-ghost" onClick={() => setDisputeTarget(null)}>
                Annuler
              </button>
              <button className="btn b-pri" disabled={loading || !disputeResolution.trim()} onClick={handleDisputeSubmit}>
                {loading ? "Enregistrement..." : "Appliquer la résolution"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
