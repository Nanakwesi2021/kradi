"use client";

import { useState } from "react";
import { useToast } from "@/components/ui/Toast";

interface Props {
  backHref?: string;
}

export function PilotFeedbackForm({ backHref = "/m/more" }: Props) {
  const toast = useToast();
  const [category, setCategory] = useState<
    "general" | "onboarding" | "credit" | "payment" | "balance_trust" | "offline" | "qr"
  >("general");
  const [satisfactionScore, setSatisfactionScore] = useState<number>(5);
  const [painPoint, setPainPoint] = useState("");
  const [suggestedImprovement, setSuggestedImprovement] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);

    try {
      const payload = {
        category,
        satisfactionScore,
        painPoint: painPoint.trim() || undefined,
        suggestedImprovement: suggestedImprovement.trim() || undefined,
        diagnosticMetadata: {
          appVersion: "0.9.0-pilot",
          platform: typeof navigator !== "undefined" ? navigator.platform : "web",
          networkStatus: typeof navigator !== "undefined" && navigator.onLine ? "online" : "offline",
          lastSyncTime: new Date().toISOString(),
        },
      };

      const res = await fetch("/api/m/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        throw new Error("Failed to submit feedback");
      }

      setSubmitted(true);
      toast("شكراً على رأيك! شكراً لك / Merci pour vos retours !", "info");
    } catch {
      toast("تعذر إرسال التعليق / Erreur lors de l'envoi", "error");
    } finally {
      setSubmitting(false);
    }
  };

  if (submitted) {
    return (
      <div className="card pad center-col" style={{ gap: 16, textAlign: "center" }}>
        <span className="ic-c ic-xl bg-pay" style={{ fontSize: 28 }}>
          ✓
        </span>
        <h2 className="h2">{"شكراً على مساهمتك / Merci !"}</h2>
        <p className="p" style={{ maxWidth: 360 }}>
          {"رأيك يساعدنا على تحسين تجربة كريدي للتجار في المغرب."}
          <br />
          {"Vos retours permettent d'améliorer KREDI pour tous les commerçants."}
        </p>
        <a href={backHref} className="btn b-ink" style={{ width: "100%", maxWidth: 280 }}>
          {"الرجوع / Retour"}
        </a>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="stack" style={{ gap: 16 }}>
      <div className="card pad stack-sm">
        <label className="lbl">{"الموضوع / Catégorie"}</label>
        <select
          className="inp"
          value={category}
          onChange={(e) => setCategory(e.target.value as typeof category)}
        >
          <option value="general">{"عام / Général"}</option>
          <option value="credit">{"تسجيل الكريدي / Enregistrement crédit"}</option>
          <option value="payment">{"تسجيل الخلاص / Enregistrement paiement"}</option>
          <option value="offline">{"المزامنة وبدون إنترنت / Hors-ligne & synchro"}</option>
          <option value="qr">{"رمز الاستجابة / QR Code"}</option>
          <option value="balance_trust">{"الثقة في الحسابات / Confiance dans le solde"}</option>
          <option value="onboarding">{"البداية والتسجيل / Démarrage & inscription"}</option>
        </select>
      </div>

      <div className="card pad stack-sm">
        <label className="lbl">{"مستوى الرضا / Niveau de satisfaction (1-5)"}</label>
        <div style={{ display: "flex", gap: 10, justifyContent: "center", margin: "8px 0" }}>
          {[1, 2, 3, 4, 5].map((star) => (
            <button
              key={star}
              type="button"
              onClick={() => setSatisfactionScore(star)}
              className="btn"
              style={{
                width: 48,
                height: 48,
                fontSize: 20,
                backgroundColor: satisfactionScore >= star ? "var(--c-ink)" : "var(--c-neutral)",
                color: satisfactionScore >= star ? "#fff" : "var(--c-ink)",
              }}
            >
              {star}★
            </button>
          ))}
        </div>
      </div>

      <div className="card pad stack-sm">
        <label className="lbl">{"أكبر صعوبة واجهتك / Principal point de friction"}</label>
        <textarea
          className="inp"
          rows={3}
          value={painPoint}
          onChange={(e) => setPainPoint(e.target.value)}
          placeholder={"شنو الحاجة اللي جاتك صعيبة؟ / Qu'avez-vous trouvé difficile ?"}
          maxLength={1000}
        />
      </div>

      <div className="card pad stack-sm">
        <label className="lbl">{"اقتراحات للتحسين / Suggestions d'amélioration"}</label>
        <textarea
          className="inp"
          rows={3}
          value={suggestedImprovement}
          onChange={(e) => setSuggestedImprovement(e.target.value)}
          placeholder={"كيفاش نقدرو نكونو أحسن؟ / Comment pouvons-nous nous améliorer ?"}
          maxLength={1000}
        />
      </div>

      <button type="submit" disabled={submitting} className="btn b-ink lg">
        {submitting ? "جاري الإرسال... / Envoi..." : "إرسال الرأي / Envoyer"}
      </button>
    </form>
  );
}
