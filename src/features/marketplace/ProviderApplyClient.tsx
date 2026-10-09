"use client";

import { useState } from "react";
import Link from "next/link";
import { useI18n } from "@/i18n/client";
import type { ProviderStatus, marketplaceProviders } from "@/server/db/schema";

interface CategoryItem {
  id: string;
  code: string;
  name: string;
  nameAr: string | null;
  kind: string;
}

type ExistingProviderItem = typeof marketplaceProviders.$inferSelect;

export function ProviderApplyClient({
  categories,
  existingProvider,
}: {
  categories: CategoryItem[];
  existingProvider: ExistingProviderItem | null;
}) {
  const { t, dir } = useI18n();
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
            {t("marketplace.statusLabel", { status: existingProvider.status })}
          </span>
          <h2 className="h2" style={{ margin: "6px 0 0" }}>{existingProvider.name}</h2>
          <p className="t2">
            {t("marketplace.applicationSubmittedNotice", { reference: existingProvider.slug ?? existingProvider.id.slice(0, 8) })}
          </p>
          <div className="card pad" style={{ backgroundColor: "var(--bg-neutral, #f8f9fa)" }}>
            <div className="t3">{t("marketplace.verificationLevel")} <strong>{existingProvider.verificationTier}</strong></div>
            <div className="t3">{t("marketplace.ice")} <strong>{existingProvider.ice ?? t("marketplace.notSpecified")}</strong></div>
            <div className="t3">{t("marketplace.ordersCompleted")} <strong>{existingProvider.orderCount}</strong></div>
          </div>
          <Link href="/m/marketplace" className="btn b-outline" style={{ marginTop: 12, textAlign: "center" }}>
            {t("marketplace.backToMarketplace")}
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
      alert(t("validation.name"));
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
        throw new Error(err.message ?? t("errors.INTERNAL"));
      }

      setSubmitted(true);
    } catch (e: unknown) {
      alert(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }

  if (submitted) {
    return (
      <div className="scroll" style={{ gap: 14 }}>
        <div className="card pad stack-sm" style={{ textAlign: "center", padding: "32px 16px" }}>
          <h2 className="h2" style={{ color: "var(--accent)" }}>{t("marketplace.applicationRegistered")}</h2>
          <p className="t2">
            {t("marketplace.joinSubtitle")}
          </p>
          <Link href="/m/marketplace" className="btn b-pri" style={{ marginTop: 14 }}>
            {t("marketplace.backToMarketplace")}
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="scroll" style={{ gap: 14 }}>
      <form onSubmit={handleSubmit} className="card pad stack" style={{ gap: 14 }}>
        <div>
          <h2 className="h2">{t("marketplace.joinEcosystem")}</h2>
          <p className="cap">{t("marketplace.joinSubtitle")}</p>
        </div>

        <div>
          <label className="lbl">{t("marketplace.companyName")}</label>
          <input
            type="text"
            className="inp"
            required
            placeholder={t("marketplace.placeholderCompanyName")}
            value={name}
            onChange={(e) => setName(e.target.value)}
            style={{ width: "100%" }}
          />
        </div>

        <div>
          <label className="lbl">{t("marketplace.activityCategories")}</label>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 4 }}>
            {categories.map((c) => (
              <button
                key={c.id}
                type="button"
                className={`btn ${selectedCategories.includes(c.code) ? "b-pri" : "b-outline"} sm`}
                onClick={() => toggleCategory(c.code)}
              >
                {dir === "rtl" && c.nameAr ? c.nameAr : c.name}
              </button>
            ))}
          </div>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
          <div>
            <label className="lbl">{t("marketplace.ice")}</label>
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
            <label className="lbl">{t("marketplace.identifiersHeader")}</label>
            <input
              type="text"
              className="inp"
              placeholder={t("marketplace.placeholderRc")}
              value={rc}
              onChange={(e) => setRc(e.target.value)}
              style={{ width: "100%" }}
            />
          </div>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
          <div>
            <label className="lbl">{t("marketplace.businessPhone")}</label>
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
            <label className="lbl">{t("marketplace.businessEmail")}</label>
            <input
              type="email"
              className="inp"
              required
              placeholder={t("marketplace.placeholderEmail")}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              style={{ width: "100%" }}
            />
          </div>
        </div>

        <div>
          <label className="lbl">{t("marketplace.primaryRegion")}</label>
          <select
            className="inp"
            value={region}
            onChange={(e) => setRegion(e.target.value)}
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

        <div>
          <label className="lbl">{t("marketplace.offerDescription")}</label>
          <textarea
            className="inp"
            rows={3}
            placeholder={t("marketplace.placeholderDescription")}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            style={{ width: "100%" }}
          />
        </div>

        <button type="submit" className="btn b-pri" disabled={loading} style={{ width: "100%", marginTop: 8 }}>
          {loading ? t("marketplace.submitting") : t("marketplace.submitApplication")}
        </button>
      </form>
    </div>
  );
}
