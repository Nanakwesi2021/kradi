"use client";

import { useState } from "react";
import { Money } from "@/components/ui/Money";
import { useI18n } from "@/i18n/client";
import type { QuoteStatus } from "@/server/db/schema";

interface QuoteItem {
  id: string;
  reference: string;
  status: QuoteStatus;
  version: number;
  subtotalMinor: number;
  shippingMinor: number;
  totalMinor: number;
  validUntil: Date | null;
  requestNotes: string | null;
  providerNotes: string | null;
  createdAt: Date;
  providerName: string;
}

export function MerchantQuotesClient({
  initialQuotes,
}: {
  initialQuotes: QuoteItem[];
}) {
  const { t, locale } = useI18n();
  const [quotes, setQuotes] = useState(initialQuotes);
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  async function handleAccept(quoteId: string) {
    setLoadingId(quoteId);
    setMessage(null);

    try {
      const res = await fetch(`/api/m/marketplace/quotes/${quoteId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "accept" }),
      });

      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.message ?? t("errors.INTERNAL"));
      }

      // Convert to order
      const clientOpId = `op-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const ordRes = await fetch("/api/m/marketplace/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          quoteId,
          clientOperationId: clientOpId,
        }),
      });

      if (!ordRes.ok) {
        const err = await ordRes.json();
        throw new Error(err.message ?? t("errors.INTERNAL"));
      }

      const ord = await ordRes.json();
      setQuotes((prev) =>
        prev.map((q) => (q.id === quoteId ? { ...q, status: "accepted" } : q))
      );
      setMessage(`${t("marketplace.acceptAndOrder")}: ${ord.orderNumber}`);
    } catch (e: unknown) {
      alert(e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingId(null);
    }
  }

  return (
    <div className="scroll" style={{ gap: 14 }}>
      {message ? (
        <div className="card pad" style={{ backgroundColor: "var(--bg-accent, #e6f4ea)", color: "var(--color-success, #137333)" }}>
          {message}
        </div>
      ) : null}

      <div className="list" style={{ gap: 12 }}>
        {quotes.map((q) => (
          <div key={q.id} className="card pad" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
              <div>
                <span className={`badge ${q.status === "quoted" ? "bg-accent" : q.status === "accepted" ? "bg-info" : "bg-neutral"}`}>
                  {q.status}
                </span>
                <h3 className="h3" style={{ margin: "4px 0 0" }}>{q.reference}</h3>
                <div className="cap">{t("marketplace.providerHeader")}: {q.providerName}</div>
              </div>

              <div style={{ textAlign: "right" }}>
                {q.totalMinor > 0 ? (
                  <div className="h3" style={{ color: "var(--accent)" }}>
                    <Money minor={q.totalMinor} locale={locale} />
                  </div>
                ) : (
                  <span className="cap">{t("marketplace.priceToBeSet")}</span>
                )}
                <div className="cap">v{q.version}</div>
              </div>
            </div>

            {q.requestNotes ? (
              <div className="t2" style={{ backgroundColor: "var(--bg-neutral, #f8f9fa)", padding: "6px 10px", borderRadius: 4 }}>
                <strong>{t("marketplace.yourRequest")}</strong> {q.requestNotes}
              </div>
            ) : null}

            {q.providerNotes ? (
              <div className="t2" style={{ backgroundColor: "var(--bg-neutral, #f1f3f4)", padding: "6px 10px", borderRadius: 4 }}>
                <strong>{t("marketplace.providerOffer")}</strong> {q.providerNotes}
              </div>
            ) : null}

            {q.status === "quoted" ? (
              <div style={{ display: "flex", gap: 10, justifyContent: "flex-end", marginTop: 8 }}>
                <button
                  className="btn b-pri sm"
                  disabled={loadingId === q.id}
                  onClick={() => handleAccept(q.id)}
                >
                  {loadingId === q.id ? t("marketplace.accepting") : t("marketplace.acceptAndOrder")}
                </button>
              </div>
            ) : null}
          </div>
        ))}

        {quotes.length === 0 ? (
          <div className="card pad" style={{ textAlign: "center", padding: "32px 16px" }}>
            <div className="cap">{t("marketplace.noQuotesYet")}</div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
