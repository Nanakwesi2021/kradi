"use client";

import { useState } from "react";
import Link from "next/link";
import { Icon } from "@/components/ui/Icon";
import { Money } from "@/components/ui/Money";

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
  shopId,
}: {
  categories: CategoryItem[];
  initialListings: ListingItem[];
  shopId: string;
}) {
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
        const err = await res.json();
        throw new Error(err.message ?? "Erreur lors de la commande");
      }

      const ord = await res.json();
      setStatusMessage(`Commande confirmée avec succès (Réf: ${ord.orderNumber}) !`);
      setOrderModalListing(null);
      setOrderNotes("");
    } catch (e: any) {
      alert(e.message);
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
          requestNotes: orderNotes.trim() || "Demande de devis pour commande régulière",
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
        const err = await res.json();
        throw new Error(err.message ?? "Erreur lors de la demande de devis");
      }

      const quote = await res.json();
      setStatusMessage(`Demande de devis envoyée (Réf: ${quote.reference}). Le prestataire vous répondra sous 24h.`);
      setQuoteModalListing(null);
      setOrderNotes("");
    } catch (e: any) {
      alert(e.message);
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
          Mes Devis
        </Link>
        <Link href="/m/marketplace/orders" className="btn b-outline sm" style={{ whiteSpace: "nowrap" }}>
          Mes Commandes
        </Link>
        <Link href="/m/marketplace/apply" className="btn b-ghost sm" style={{ whiteSpace: "nowrap" }}>
          + Devenir Fournisseur
        </Link>
      </div>

      {/* Search and filters */}
      <div className="card pad stack-sm">
        <input
          type="search"
          className="inp"
          placeholder="Rechercher produit, grossiste, TPE, transport..."
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          style={{ width: "100%" }}
        />

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginTop: 8 }}>
          <div>
            <label className="lbl">Catégorie</label>
            <select
              className="inp"
              value={selectedCategory}
              onChange={(e) => setSelectedCategory(e.target.value)}
              style={{ width: "100%" }}
            >
              <option value="all">Toutes les catégories</option>
              {categories.map((c) => (
                <option key={c.id} value={c.code}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="lbl">Région</label>
            <select
              className="inp"
              value={selectedRegion}
              onChange={(e) => setSelectedRegion(e.target.value)}
              style={{ width: "100%" }}
            >
              <option value="all_morocco">Tout le Maroc</option>
              <option value="Casablanca-Settat">Casablanca-Settat</option>
              <option value="Rabat-Salé-Kénitra">Rabat-Salé-Kénitra</option>
              <option value="Marrakech-Safi">Marrakech-Safi</option>
              <option value="Fès-Meknès">Fès-Meknès</option>
              <option value="Tanger-Tétouan-Al Hoceïma">Tanger-Tétouan</option>
              <option value="Souss-Massa">Souss-Massa (Agadir)</option>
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
                  {l.category.name}
                </span>
                <h3 className="h3" style={{ margin: 0 }}>{l.title}</h3>
                <div className="cap" style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 2 }}>
                  <span>{l.provider.name}</span>
                  {l.provider.isVerified ? (
                    <span className="badge bg-accent" style={{ fontSize: 10, padding: "2px 6px" }}>
                      ✓ Vérifié KREDI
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
                    <Money minor={l.priceMinor} />
                    <span className="cap" style={{ fontSize: 11 }}> / {l.unit}</span>
                  </div>
                ) : (
                  <span className="badge bg-neutral">Sur devis</span>
                )}
                <div className="cap" style={{ fontSize: 11 }}>Délai: {l.leadTimeDays} j</div>
              </div>
            </div>

            {l.description ? <p className="t2" style={{ margin: 0, color: "var(--muted)" }}>{l.description}</p> : null}

            <div style={{ display: "flex", gap: 8, marginTop: 8, justifyContent: "flex-end" }}>
              <button
                className="btn b-ghost sm"
                onClick={() => {
                  setQuoteModalListing(l);
                  setQuantity(1);
                }}
              >
                Demander un devis
              </button>

              {l.priceMinor ? (
                <button
                  className="btn b-pri sm"
                  onClick={() => {
                    setOrderModalListing(l);
                    setQuantity(1);
                  }}
                >
                  Commander
                </button>
              ) : null}
            </div>
          </div>
        ))}

        {filteredListings.length === 0 ? (
          <div className="card pad" style={{ textAlign: "center", padding: "32px 16px" }}>
            <div className="cap">Aucune offre trouvée pour ces critères de recherche.</div>
          </div>
        ) : null}
      </div>

      {/* Modal Commande Directe */}
      {orderModalListing ? (
        <div className="modal-backdrop" style={{ position: "fixed", inset: 0, backgroundColor: "rgba(0,0,0,0.5)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 100 }}>
          <div className="card pad" style={{ width: 400, maxWidth: "90%", backgroundColor: "var(--bg-card, #fff)" }}>
            <h3 className="h3">Commander: {orderModalListing.title}</h3>
            <p className="cap">Fournisseur: {orderModalListing.provider.name}</p>

            <div style={{ marginTop: 14 }}>
              <label className="lbl">Quantité ({orderModalListing.unit}s)</label>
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
              <label className="lbl">Ville de livraison</label>
              <input
                type="text"
                className="inp"
                value={city}
                onChange={(e) => setCity(e.target.value)}
                style={{ width: "100%" }}
              />
            </div>

            <div style={{ marginTop: 10 }}>
              <label className="lbl">Instructions de livraison</label>
              <textarea
                className="inp"
                rows={2}
                placeholder="Ex: Livrer le matin, sonner au hanout..."
                value={orderNotes}
                onChange={(e) => setOrderNotes(e.target.value)}
                style={{ width: "100%" }}
              />
            </div>

            <div style={{ marginTop: 14, padding: "10px", backgroundColor: "var(--bg-neutral, #f1f3f4)", borderRadius: 6 }}>
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span>Total estimé:</span>
                <strong>
                  <Money minor={(orderModalListing.priceMinor ?? 0) * quantity} />
                </strong>
              </div>
            </div>

            <div style={{ display: "flex", gap: 10, justifyContent: "flex-end", marginTop: 18 }}>
              <button className="btn b-ghost" onClick={() => setOrderModalListing(null)}>
                Annuler
              </button>
              <button className="btn b-pri" disabled={submitting} onClick={handleDirectOrder}>
                {submitting ? "Validation..." : "Valider la commande"}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Modal Demande de Devis */}
      {quoteModalListing ? (
        <div className="modal-backdrop" style={{ position: "fixed", inset: 0, backgroundColor: "rgba(0,0,0,0.5)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 100 }}>
          <div className="card pad" style={{ width: 400, maxWidth: "90%", backgroundColor: "var(--bg-card, #fff)" }}>
            <h3 className="h3">Demander un devis</h3>
            <p className="cap">{quoteModalListing.title} · {quoteModalListing.provider.name}</p>

            <div style={{ marginTop: 14 }}>
              <label className="lbl">Quantité souhaitée ({quoteModalListing.unit}s)</label>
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
              <label className="lbl">Précisions & Besoins particuliers</label>
              <textarea
                className="inp"
                rows={3}
                placeholder="Ex: Délais souhaités, fréquence de réapprovisionnement..."
                value={orderNotes}
                onChange={(e) => setOrderNotes(e.target.value)}
                style={{ width: "100%" }}
              />
            </div>

            <div style={{ display: "flex", gap: 10, justifyContent: "flex-end", marginTop: 18 }}>
              <button className="btn b-ghost" onClick={() => setQuoteModalListing(null)}>
                Annuler
              </button>
              <button className="btn b-pri" disabled={submitting} onClick={handleRequestQuote}>
                {submitting ? "Envoi..." : "Envoyer la demande"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
