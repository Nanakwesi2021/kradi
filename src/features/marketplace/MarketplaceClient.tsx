"use client";

import { useState } from "react";
import Link from "next/link";
import { Money } from "@/components/ui/Money";
import { useI18n } from "@/i18n/client";

interface ListingItem {
  id: string;
  title: string;
  description: string | null;
  pricingModel: string;
  priceMinor: number | null;
  unit: string;
  minOrderQtyMilli: number;
  currency: string;
  leadTimeDays: number;
  category: {
    code: string;
    name: string;
    nameAr: string | null;
    kind: string;
  };
  provider: {
    id: string;
    slug: string;
    name: string;
    operatingRegions: string[];
    verificationTier: string;
    isVerified: boolean;
    ratingAvg: number;
    ratingCount: number;
  };
}

interface CategoryItem {
  id: string;
  code: string;
  name: string;
  nameAr: string | null;
  kind: string;
}

export function MarketplaceClient({
  categories,
  initialListings,
  shopId: _shopId,
}: {
  categories: CategoryItem[];
  initialListings: ListingItem[];
  shopId: string;
}) {
  const { locale, dir, t } = useI18n();
  const [selectedCategory, setSelectedCategory] = useState<string>("all");
  const [selectedRegion, setSelectedRegion] = useState<string>("all_morocco");
  const [searchQuery, setSearchQuery] = useState("");
  const [orderModalListing, setOrderModalListing] = useState<ListingItem | null>(null);
  const [quoteModalListing, setQuoteModalListing] = useState<ListingItem | null>(null);
  const [quantity, setQuantity] = useState(1);
  const [orderNotes, setOrderNotes] = useState("");
  const [city, setCity] = useState("Casablanca");
  const [submitting, setSubmitting] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const filteredListings = initialListings.filter((l) => {
    if (selectedCategory !== "all" && l.category.code !== selectedCategory) return false;
    if (selectedRegion !== "all_morocco") {
      const matchRegion =
        l.provider.operatingRegions.includes("all_morocco") ||
        l.provider.operatingRegions.includes(selectedRegion);
      if (!matchRegion) return false;
    }
    if (searchQuery.trim().length > 0) {
      const q = searchQuery.toLowerCase();
      const matchText =
        l.title.toLowerCase().includes(q) ||
        l.provider.name.toLowerCase().includes(q) ||
        (l.description?.toLowerCase().includes(q) ?? false);
      if (!matchText) return false;
    }
    return true;
  });

  async function handleDirectOrder() {
    if (!orderModalListing) return;
    setSubmitting(true);
    setStatusMessage(null);

    try {
      const clientOpId = `op-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const res = await fetch("/api/m/marketplace/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          providerId: orderModalListing.provider.id,
          listingId: orderModalListing.id,
          qtyMilli: quantity * 1000,
          clientOperationId: clientOpId,
          deliveryNotes: orderNotes.trim() || null,
          shippingAddress: {
            city,
            recipientName: "Gérant Boutique",
          },
        }),
      });

      if (!res.ok) {
        const err = (await res.json()) as { message?: string };
        throw new Error(err.message ?? t("errors.INTERNAL"));
      }

      const ord = (await res.json()) as { orderNumber: string };
      setStatusMessage(`${t("marketplace.order")} #${ord.orderNumber}`);
      setOrderModalListing(null);
      setOrderNotes("");
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      alert(msg);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRequestQuote() {
    if (!quoteModalListing) return;
    setSubmitting(true);
    setStatusMessage(null);

    try {
      const res = await fetch("/api/m/marketplace/quotes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          providerId: quoteModalListing.provider.id,
          listingId: quoteModalListing.id,
          requestNotes: orderNotes.trim() || null,
          lines: [
            {
              listingId: quoteModalListing.id,
              description: quoteModalListing.title,
              qtyMilli: quantity * 1000,
              unit: quoteModalListing.unit,
            },
          ],
        }),
      });

      if (!res.ok) {
        const err = (await res.json()) as { message?: string };
        throw new Error(err.message ?? t("errors.INTERNAL"));
      }

      const quote = (await res.json()) as { reference: string };
      setStatusMessage(`${t("marketplace.requestQuote")} (${quote.reference})`);
      setQuoteModalListing(null);
      setOrderNotes("");
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      alert(msg);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="scroll" style={{ gap: 14 }}>
      {statusMessage ? (
        <div className="card pad" style={{ backgroundColor: "var(--bg-accent, #e6f4ea)", color: "var(--color-success, #137333)" }}>
          {statusMessage}
        </div>
      ) : null}

      {/* Top quick navigation shortcuts */}
      <div style={{ display: "flex", gap: 8, overflowX: "auto", paddingBottom: 4 }}>
        <Link href="/m/marketplace/quotes" className="btn b-outline sm" style={{ whiteSpace: "nowrap" }}>
          {t("marketplace.myQuotes")}
        </Link>
        <Link href="/m/marketplace/orders" className="btn b-outline sm" style={{ whiteSpace: "nowrap" }}>
          {t("marketplace.myOrders")}
        </Link>
        <Link href="/m/marketplace/apply" className="btn b-ghost sm" style={{ whiteSpace: "nowrap" }}>
          {t("marketplace.becomeProvider")}
        </Link>
      </div>

      {/* Search and filters */}
      <div className="card pad stack-sm">
        <input
          type="search"
          className="inp"
          placeholder={t("marketplace.searchPlaceholder")}
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          style={{ width: "100%" }}
        />

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginTop: 8 }}>
          <div>
            <label className="lbl">{t("marketplace.category")}</label>
            <select
              className="inp"
              value={selectedCategory}
              onChange={(e) => setSelectedCategory(e.target.value)}
              style={{ width: "100%" }}
            >
              <option value="all">{t("marketplace.allCategories")}</option>
              {categories.map((c) => (
                <option key={c.id} value={c.code}>
                  {dir === "rtl" && c.nameAr ? c.nameAr : c.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="lbl">{t("marketplace.region")}</label>
            <select
              className="inp"
              value={selectedRegion}
              onChange={(e) => setSelectedRegion(e.target.value)}
              style={{ width: "100%" }}
            >
              <option value="all_morocco">{t("marketplace.allMorocco")}</option>
              <option value="Casablanca-Settat">{t("marketplace.regions.casablanca")}</option>
              <option value="Rabat-Salé-Kénitra">{t("marketplace.regions.rabat")}</option>
              <option value="Marrakech-Safi">{t("marketplace.regions.marrakech")}</option>
              <option value="Fès-Meknès">{t("marketplace.regions.fes")}</option>
              <option value="Tanger-Tétouan-Al Hoceïma">{t("marketplace.regions.tanger")}</option>
            </select>
          </div>
        </div>
      </div>

      {/* Listings Grid */}
      <div className="list" style={{ gap: 12 }}>
        {filteredListings.map((l) => (
          <div key={l.id} className="card pad" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
              <div>
                <span className="badge bg-neutral" style={{ fontSize: 11, marginBottom: 4 }}>
                  {dir === "rtl" && l.category.nameAr ? l.category.nameAr : l.category.name}
                </span>
                <h3 className="h3" style={{ margin: 0 }}>{l.title}</h3>
                <div className="cap" style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 2 }}>
                  <span>{l.provider.name}</span>
                  {l.provider.isVerified ? (
                    <span className="badge bg-accent" style={{ fontSize: 10, padding: "2px 6px" }}>
                      {t("marketplace.verifiedBadge")}
                    </span>
                  ) : null}
                  {l.provider.ratingCount > 0 ? (
                    <span>★ {(l.provider.ratingAvg / 100).toFixed(1)} ({l.provider.ratingCount})</span>
                  ) : null}
                </div>
              </div>

              <div style={{ textAlign: "right" }}>
                {l.priceMinor ? (
                  <div className="h3" style={{ color: "var(--accent)" }}>
                    <Money minor={l.priceMinor} locale={locale} />
                    <span className="cap" style={{ fontSize: 11 }}> / {l.unit}</span>
                  </div>
                ) : (
                  <span className="badge bg-neutral">{t("marketplace.onQuote")}</span>
                )}
                <div className="cap" style={{ fontSize: 11 }}>{l.leadTimeDays} j</div>
              </div>
            </div>

            {l.description ? <p className="t2" style={{ margin: 0, color: "var(--muted)" }}>{l.description}</p> : null}

            <div style={{ display: "flex", gap: 8, marginTop: 8, justifyContent: "flex-end" }}>
              <button
                type="button"
                className="btn b-ghost sm"
                onClick={() => {
                  setQuoteModalListing(l);
                  setQuantity(1);
                }}
              >
                {t("marketplace.requestQuote")}
              </button>

              {l.priceMinor ? (
                <button
                  type="button"
                  className="btn b-pri sm"
                  onClick={() => {
                    setOrderModalListing(l);
                    setQuantity(1);
                  }}
                >
                  {t("marketplace.order")}
                </button>
              ) : null}
            </div>
          </div>
        ))}

        {filteredListings.length === 0 ? (
          <div className="card pad" style={{ textAlign: "center", padding: "32px 16px" }}>
            <div className="cap">{t("marketplace.noOffersFound")}</div>
          </div>
        ) : null}
      </div>

      {/* Modal Commande Directe */}
      {orderModalListing ? (
        <div className="modal-backdrop" style={{ position: "fixed", inset: 0, backgroundColor: "rgba(0,0,0,0.5)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 100 }}>
          <div className="card pad" style={{ width: 400, maxWidth: "90%", backgroundColor: "var(--bg-card, #fff)" }}>
            <h3 className="h3">{t("marketplace.order")}: {orderModalListing.title}</h3>
            <p className="cap">{orderModalListing.provider.name}</p>

            <div style={{ marginTop: 14 }}>
              <label className="lbl">{t("marketplace.orderQuantity")} ({orderModalListing.unit}s)</label>
              <input
                type="number"
                min={1}
                className="inp"
                value={quantity}
                onChange={(e) => setQuantity(Math.max(1, parseInt(e.target.value) || 1))}
                style={{ width: "100%" }}
              />
            </div>

            <div style={{ marginTop: 10 }}>
              <label className="lbl">{t("marketplace.deliveryCity")}</label>
              <input
                type="text"
                className="inp"
                value={city}
                onChange={(e) => setCity(e.target.value)}
                style={{ width: "100%" }}
              />
            </div>

            <div style={{ marginTop: 10 }}>
              <label className="lbl">{t("marketplace.deliveryInstructions")}</label>
              <textarea
                className="inp"
                rows={2}
                placeholder={t("marketplace.deliveryInstructionsPlaceholder")}
                value={orderNotes}
                onChange={(e) => setOrderNotes(e.target.value)}
                style={{ width: "100%" }}
              />
            </div>

            <div style={{ marginTop: 14, padding: "10px", backgroundColor: "var(--bg-neutral, #f1f3f4)", borderRadius: 6 }}>
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span>{t("marketplace.estimatedTotal")}</span>
                <strong>
                  <Money minor={(orderModalListing.priceMinor ?? 0) * quantity} locale={locale} />
                </strong>
              </div>
            </div>

            <div style={{ display: "flex", gap: 10, justifyContent: "flex-end", marginTop: 18 }}>
              <button type="button" className="btn b-ghost" onClick={() => setOrderModalListing(null)}>
                {t("common.cancel")}
              </button>
              <button type="button" className="btn b-pri" disabled={submitting} onClick={handleDirectOrder}>
                {submitting ? t("common.loading") : t("marketplace.order")}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Modal Demande de Devis */}
      {quoteModalListing ? (
        <div className="modal-backdrop" style={{ position: "fixed", inset: 0, backgroundColor: "rgba(0,0,0,0.5)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 100 }}>
          <div className="card pad" style={{ width: 400, maxWidth: "90%", backgroundColor: "var(--bg-card, #fff)" }}>
            <h3 className="h3">{t("marketplace.requestQuote")}</h3>
            <p className="cap">{quoteModalListing.title} · {quoteModalListing.provider.name}</p>

            <div style={{ marginTop: 14 }}>
              <label className="lbl">{t("marketplace.orderQuantity")} ({quoteModalListing.unit}s)</label>
              <input
                type="number"
                min={1}
                className="inp"
                value={quantity}
                onChange={(e) => setQuantity(Math.max(1, parseInt(e.target.value) || 1))}
                style={{ width: "100%" }}
              />
            </div>

            <div style={{ marginTop: 10 }}>
              <label className="lbl">{t("marketplace.detailsAndNeeds")}</label>
              <textarea
                className="inp"
                rows={3}
                placeholder={t("marketplace.detailsPlaceholder")}
                value={orderNotes}
                onChange={(e) => setOrderNotes(e.target.value)}
                style={{ width: "100%" }}
              />
            </div>

            <div style={{ display: "flex", gap: 10, justifyContent: "flex-end", marginTop: 18 }}>
              <button type="button" className="btn b-ghost" onClick={() => setQuoteModalListing(null)}>
                {t("common.cancel")}
              </button>
              <button type="button" className="btn b-pri" disabled={submitting} onClick={handleRequestQuote}>
                {submitting ? t("common.sending") : t("marketplace.requestQuote")}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
