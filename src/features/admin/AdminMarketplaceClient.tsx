"use client";

import { useState } from "react";
import { Money } from "@/components/ui/Money";
import { useI18n } from "@/i18n/client";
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
  const { t, locale } = useI18n();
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
        throw new Error(err.message ?? t("errors.INTERNAL"));
      }

      setProviders((prev) =>
        prev.map((p) =>
          p.id === verifyTarget.id
            ? { ...p, status: verifyStatus, verificationTier: verifyTier }
            : p
        )
      );

      setActionMessage(`${verifyTarget.name}: ${verifyStatus}`);
      setVerifyTarget(null);
      setVerifyNotes("");
    } catch (e: unknown) {
      alert(e instanceof Error ? e.message : String(e));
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
        throw new Error(err.message ?? t("errors.INTERNAL"));
      }

      setDisputes((prev) =>
        prev.map((d) =>
          d.id === disputeTarget.id
            ? { ...d, status: disputeAction === "rejected" ? "rejected" : "resolved" }
            : d
        )
      );

      setActionMessage(`${disputeTarget.reference}: ${disputeAction}`);
      setDisputeTarget(null);
      setDisputeResolution("");
    } catch (e: unknown) {
      alert(e instanceof Error ? e.message : String(e));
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
          {t("marketplace.tabProviders", { count: providers.length })}
        </button>
        <button
          className={`btn ${tab === "disputes" ? "b-pri" : "b-ghost"} sm`}
          onClick={() => setTab("disputes")}
        >
          {t("marketplace.tabDisputes", { count: disputes.filter((d) => d.status === "open").length })}
        </button>
      </div>

      {tab === "providers" ? (
        <div className="card" style={{ marginTop: 16, overflowX: "auto" }}>
          <table className="tbl" style={{ width: "100%", textAlign: "left" }}>
            <thead>
              <tr>
                <th>{t("marketplace.providerHeader")}</th>
                <th>{t("marketplace.activityCategories")}</th>
                <th>{t("marketplace.identifiersHeader")}</th>
                <th>{t("marketplace.statusHeader")}</th>
                <th>{t("marketplace.tierHeader")}</th>
                <th>{t("marketplace.reputationHeader")}</th>
                <th>{t("marketplace.actionHeader")}</th>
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
                    <div className="t3">{t("marketplace.ice")} {p.ice ?? t("marketplace.notSpecified")}</div>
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
                  <td>{t("marketplace.ordersCount", { count: p.orderCount })}</td>
                  <td>
                    <button
                      className="btn b-outline sm"
                      onClick={() => {
                        setVerifyTarget(p);
                        setVerifyStatus(p.status === "applied" ? "verified" : "active");
                      }}
                    >
                      {t("marketplace.resolve")}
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
                <th>{t("marketplace.disputeReference")}</th>
                <th>{t("marketplace.orderNumber")}</th>
                <th>{t("marketplace.providerHeader")}</th>
                <th>{t("marketplace.reasonHeader")}</th>
                <th>{t("marketplace.amountHeader")}</th>
                <th>{t("marketplace.statusHeader")}</th>
                <th>{t("marketplace.actionHeader")}</th>
              </tr>
            </thead>
            <tbody>
              {disputes.map((d) => (
                <tr key={d.id}>
                  <td><strong>{d.reference}</strong></td>
                  <td>{d.orderNumber}</td>
                  <td>{d.providerName}</td>
                  <td><span className="badge bg-warn">{d.reason}</span></td>
                  <td><Money minor={d.claimAmountMinor} locale={locale} /></td>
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
                        {t("marketplace.resolve")}
                      </button>
                    ) : (
                      <span className="cap">{t("marketplace.closed")}</span>
                    )}
                  </td>
                </tr>
              ))}
              {disputes.length === 0 ? (
                <tr>
                  <td colSpan={7} style={{ textAlign: "center", padding: 24 }} className="cap">
                    {t("marketplace.noDisputesInProgress")}
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      )}

      {/* Modal Provider Verification */}
      {verifyTarget ? (
        <div className="modal-backdrop" style={{ position: "fixed", inset: 0, backgroundColor: "rgba(0,0,0,0.5)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 100 }}>
          <div className="card pad" style={{ width: 440, maxWidth: "90%", backgroundColor: "var(--bg-card, #fff)" }}>
            <h3 className="h3">{t("marketplace.verifyProviderTitle", { name: verifyTarget.name })}</h3>
            <p className="cap">{t("marketplace.verifyProviderSubtitle")}</p>

            <div style={{ marginTop: 14 }}>
              <label className="lbl">{t("marketplace.newStatus")}</label>
              <select
                className="inp"
                value={verifyStatus}
                onChange={(e) => setVerifyStatus(e.target.value as ProviderStatus)}
                style={{ width: "100%" }}
              >
                {(["under_review", "verified", "active", "suspended", "revoked"] as const).map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
            </div>

            <div style={{ marginTop: 14 }}>
              <label className="lbl">{t("marketplace.verificationTier")}</label>
              <select
                className="inp"
                value={verifyTier}
                onChange={(e) => setVerifyTier(e.target.value as "basic" | "standard" | "certified")}
                style={{ width: "100%" }}
              >
                {(["basic", "standard", "certified"] as const).map((tr) => (
                  <option key={tr} value={tr}>{tr}</option>
                ))}
              </select>
            </div>

            <div style={{ marginTop: 14 }}>
              <label className="lbl">{t("marketplace.auditNotesRequired")}</label>
              <textarea
                className="inp"
                rows={3}
                placeholder={t("marketplace.auditNotesPlaceholder")}
                value={verifyNotes}
                onChange={(e) => setVerifyNotes(e.target.value)}
                style={{ width: "100%" }}
              />
            </div>

            <div style={{ display: "flex", gap: 10, justifyContent: "flex-end", marginTop: 18 }}>
              <button className="btn b-ghost" onClick={() => setVerifyTarget(null)}>
                {t("common.cancel")}
              </button>
              <button className="btn b-pri" disabled={loading || !verifyNotes.trim()} onClick={handleVerifySubmit}>
                {loading ? t("marketplace.submitting") : t("marketplace.resolve")}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Modal Dispute Resolution */}
      {disputeTarget ? (
        <div className="modal-backdrop" style={{ position: "fixed", inset: 0, backgroundColor: "rgba(0,0,0,0.5)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 100 }}>
          <div className="card pad" style={{ width: 440, maxWidth: "90%", backgroundColor: "var(--bg-card, #fff)" }}>
            <h3 className="h3">{t("marketplace.disputeResolutionTitle", { reference: disputeTarget.reference })}</h3>
            <p className="cap">{t("marketplace.disputeOrderSummary", { orderNumber: disputeTarget.orderNumber })} <Money minor={disputeTarget.claimAmountMinor} locale={locale} /></p>

            <div style={{ marginTop: 14 }}>
              <label className="lbl">{t("marketplace.arbitrationDecision")}</label>
              <select
                className="inp"
                value={disputeAction}
                onChange={(e) => setDisputeAction(e.target.value as "refund_full" | "refund_partial" | "rejected" | "mutual_agreement")}
                style={{ width: "100%" }}
              >
                <option value="refund_partial">{t("marketplace.refundPartial")}</option>
                <option value="refund_full">{t("marketplace.refundFull")}</option>
                <option value="mutual_agreement">{t("marketplace.mutualAgreement")}</option>
                <option value="rejected">{t("marketplace.rejectClaim")}</option>
              </select>
            </div>

            <div style={{ marginTop: 14 }}>
              <label className="lbl">{t("marketplace.decisionReason")}</label>
              <textarea
                className="inp"
                rows={3}
                placeholder={t("marketplace.arbitrationPlaceholder")}
                value={disputeResolution}
                onChange={(e) => setDisputeResolution(e.target.value)}
                style={{ width: "100%" }}
              />
            </div>

            <div style={{ display: "flex", gap: 10, justifyContent: "flex-end", marginTop: 18 }}>
              <button className="btn b-ghost" onClick={() => setDisputeTarget(null)}>
                {t("common.cancel")}
              </button>
              <button className="btn b-pri" disabled={loading || !disputeResolution.trim()} onClick={handleDisputeSubmit}>
                {loading ? t("marketplace.submitting") : t("marketplace.resolve")}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
