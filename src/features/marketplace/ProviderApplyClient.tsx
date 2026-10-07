"use client";

import { useState } from "react";
import Link from "next/link";

interface CategoryItem {
  id: string;
  code: string;
  name: string;
  nameAr: string | null;
  kind: string;
}

export function ProviderApplyClient({
  categories,
  existingProvider,
}: {
  categories: CategoryItem[];
  existingProvider: any | null;
}) {
  const [name, setName] = useState("");
  const [selectedCategories, setSelectedCategories] = useState<string[]>([]);
  const [rc, setRc] = useState("");
  const [ice, setIce] = useState("");
  const [phone, setPhone] = useState("+212");
  const [email, setEmail] = useState("");
  const [region, setRegion] = useState("Casablanca-Settat");
  const [description, setDescription] = useState("");
  const [loading, setLoading] = useState(false);
  const [submitted, setSubmitted] = useState(Boolean(existingProvider));

  if (existingProvider) {
    return (
      <div className="scroll" style={{ gap: 14 }}>
        <div className="card pad stack-sm">
          <span className={`badge ${existingProvider.status === "active" ? "bg-accent" : existingProvider.status === "verified" ? "bg-info" : "bg-neutral"}`}>
            Statut: {existingProvider.status}
          </span>
          <h2 className="h2" style={{ margin: "6px 0 0" }}>{existingProvider.name}</h2>
          <p className="t2">
            Votre dossier de prestataire est enregistré sous la référence <strong>{existingProvider.reference}</strong>.
          </p>
          <div className="card pad" style={{ backgroundColor: "var(--bg-neutral, #f8f9fa)" }}>
            <div className="t3">Niveau de vérification: <strong>{existingProvider.verificationTier}</strong></div>
            <div className="t3">ICE: <strong>{existingProvider.ice ?? "Non renseigné"}</strong></div>
            <div className="t3">Commandes réalisées: <strong>{existingProvider.orderCount}</strong></div>
          </div>
          <Link href="/m/marketplace" className="btn b-outline" style={{ marginTop: 12, textAlign: "center" }}>
            Retour à la Marketplace
          </Link>
        </div>
      </div>
    );
  }

  function toggleCategory(code: string) {
    setSelectedCategories((prev) =>
      prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code]
    );
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim() || selectedCategories.length === 0 || !email.trim()) {
      alert("Veuillez renseigner le nom de l'entreprise, au moins une catégorie et un email valide.");
      return;
    }

    setLoading(true);
    try {
      const res = await fetch("/api/m/marketplace/providers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          categoryCodes: selectedCategories,
          businessRegistration: rc.trim() || null,
          ice: ice.trim() || null,
          phone: phone.trim(),
          email: email.trim(),
          operatingRegions: [region],
          description: description.trim() || null,
        }),
      });

      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.message ?? "Erreur lors de l'enregistrement");
      }

      setSubmitted(true);
    } catch (e: any) {
      alert(e.message);
    } finally {
      setLoading(false);
    }
  }

  if (submitted) {
    return (
      <div className="scroll" style={{ gap: 14 }}>
        <div className="card pad stack-sm" style={{ textAlign: "center", padding: "32px 16px" }}>
          <h2 className="h2" style={{ color: "var(--accent)" }}>Candidature Enregistrée !</h2>
          <p className="t2">
            Votre dossier de prestataire a été transmis à l'équipe de vérification KREDI.
            Vous recevrez une notification dès validation de vos informations légales (RC / ICE).
          </p>
          <Link href="/m/marketplace" className="btn b-pri" style={{ marginTop: 14 }}>
            Retour à la Marketplace
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="scroll" style={{ gap: 14 }}>
      <form onSubmit={handleSubmit} className="card pad stack" style={{ gap: 14 }}>
        <div>
          <h2 className="h2">Rejoignez l'écosystème KREDI</h2>
          <p className="cap">Proposez vos produits, livraisons ou services aux commerçants de proximité.</p>
        </div>

        <div>
          <label className="lbl">Nom de l'entreprise ou marque *</label>
          <input
            type="text"
            className="inp"
            required
            placeholder="Ex: Grossiste Atlas SARL"
            value={name}
            onChange={(e) => setName(e.target.value)}
            style={{ width: "100%" }}
          />
        </div>

        <div>
          <label className="lbl">Catégories d'activités *</label>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 4 }}>
            {categories.map((c) => (
              <button
                key={c.id}
                type="button"
                className={`btn ${selectedCategories.includes(c.code) ? "b-pri" : "b-outline"} sm`}
                onClick={() => toggleCategory(c.code)}
              >
                {c.name}
              </button>
            ))}
          </div>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
          <div>
            <label className="lbl">ICE (15 chiffres)</label>
            <input
              type="text"
              className="inp"
              placeholder="001234567890123"
              value={ice}
              onChange={(e) => setIce(e.target.value)}
              style={{ width: "100%" }}
            />
          </div>

          <div>
            <label className="lbl">Registre du Commerce (RC)</label>
            <input
              type="text"
              className="inp"
              placeholder="RC-Casablanca-12345"
              value={rc}
              onChange={(e) => setRc(e.target.value)}
              style={{ width: "100%" }}
            />
          </div>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
          <div>
            <label className="lbl">Téléphone professionnel *</label>
            <input
              type="tel"
              className="inp"
              required
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              style={{ width: "100%" }}
            />
          </div>

          <div>
            <label className="lbl">Email professionnel *</label>
            <input
              type="email"
              className="inp"
              required
              placeholder="contact@entreprise.ma"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              style={{ width: "100%" }}
            />
          </div>
        </div>

        <div>
          <label className="lbl">Région principale d'intervention</label>
          <select
            className="inp"
            value={region}
            onChange={(e) => setRegion(e.target.value)}
            style={{ width: "100%" }}
          >
            <option value="all_morocco">Tout le Maroc (National)</option>
            <option value="Casablanca-Settat">Casablanca-Settat</option>
            <option value="Rabat-Salé-Kénitra">Rabat-Salé-Kénitra</option>
            <option value="Marrakech-Safi">Marrakech-Safi</option>
            <option value="Fès-Meknès">Fès-Meknès</option>
            <option value="Tanger-Tétouan-Al Hoceïma">Tanger-Tétouan</option>
            <option value="Souss-Massa">Souss-Massa (Agadir)</option>
          </select>
        </div>

        <div>
          <label className="lbl">Description de votre offre & catalogue</label>
          <textarea
            className="inp"
            rows={3}
            placeholder="Présentez brièvement vos produits, conditions tarifaires et zones desservies..."
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            style={{ width: "100%" }}
          />
        </div>

        <button type="submit" className="btn b-pri" disabled={loading} style={{ width: "100%", marginTop: 8 }}>
          {loading ? "Transmission du dossier..." : "Soumettre mon dossier de prestataire"}
        </button>
      </form>
    </div>
  );
}
