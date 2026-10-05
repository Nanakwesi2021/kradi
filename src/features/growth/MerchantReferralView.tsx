"use client";

import { useState } from "react";
import { useToast } from "@/components/ui/Toast";

interface Props {
  referralCode: string;
  shareUrl: string;
  totalReferrals: number;
  qualifiedReferrals: number;
  rewardedCount: number;
}

export function MerchantReferralView({
  referralCode,
  shareUrl,
  totalReferrals,
  qualifiedReferrals,
  rewardedCount,
}: Props) {
  const toast = useToast();
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard) {
        await navigator.clipboard.writeText(shareUrl);
        setCopied(true);
        toast("تم نسخ رابط الدعوة! / Lien copié !", "info");
        setTimeout(() => setCopied(false), 3000);
      }
    } catch {
      toast("تعذر نسخ الرابط / Échec de la copie", "error");
    }
  };

  const shareText = `السلام عليكم، كنستعمل تطبيق كـريدي باش نسجل ديون ومعاملات الحانوت بسهولة وبلا مشاكل الحسابات. سجّل معايا الحانوت ديالك:\n${shareUrl}`;
  const whatsappUrl = `https://wa.me/?text=${encodeURIComponent(shareText)}`;

  return (
    <div className="stack" style={{ gap: 16 }}>
      {/* Referral Card */}
      <div className="card pad center-col" style={{ gap: 12, textAlign: "center" }}>
        <span className="ic-c ic-xl bg-pay" style={{ fontSize: 24 }}>
          🎁
        </span>
        <h2 className="h2" style={{ margin: 0 }}>
          {"دعوة تاجر / Parrainez un commerçant"}
        </h2>
        <p className="p" style={{ margin: 0, fontSize: 14, maxWidth: 340 }}>
          {"شارك كـريدي مع أصحاب المحلات في حومتك. عندما يفعل التاجر حسابه، تستفيد من مزايا حصرية."}
          <br />
          {"Partagez KREDI avec d'autres commerçants et profitez d'avantages exclusifs."}
        </p>

        {/* Code display */}
        <div
          style={{
            backgroundColor: "var(--c-neutral)",
            padding: "12px 24px",
            borderRadius: 8,
            fontFamily: "monospace",
            fontSize: 22,
            fontWeight: "bold",
            letterSpacing: 2,
            margin: "8px 0",
          }}
        >
          {referralCode}
        </div>

        {/* Action buttons */}
        <div style={{ display: "flex", gap: 10, width: "100%", maxWidth: 340 }}>
          <button type="button" onClick={handleCopy} className="btn b-ink grow">
            {copied ? "تم النسخ ✓" : "نسخ الرابط / Copier"}
          </button>
          <a
            href={whatsappUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="btn"
            style={{ backgroundColor: "#25D366", color: "#fff" }}
          >
            {"واتساب / WhatsApp"}
          </a>
        </div>
      </div>

      {/* Stats Card */}
      <div className="card pad stack-sm">
        <h3 className="h3" style={{ margin: 0 }}>
          {"إحصائيات الدعوات / Vos statistiques"}
        </h3>
        <div className="grid-3" style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 10, marginTop: 8 }}>
          <div className="card pad-sm center-col" style={{ textAlign: "center", backgroundColor: "var(--c-neutral)" }}>
            <div className="h2" style={{ margin: 0 }}>
              {totalReferrals}
            </div>
            <div className="cap">{"الدعوات / Partages"}</div>
          </div>
          <div className="card pad-sm center-col" style={{ textAlign: "center", backgroundColor: "var(--c-neutral)" }}>
            <div className="h2" style={{ margin: 0, color: "var(--c-pay)" }}>
              {qualifiedReferrals}
            </div>
            <div className="cap">{"المفعّلون / Activés"}</div>
          </div>
          <div className="card pad-sm center-col" style={{ textAlign: "center", backgroundColor: "var(--c-neutral)" }}>
            <div className="h2" style={{ margin: 0, color: "var(--c-accent)" }}>
              {rewardedCount}
            </div>
            <div className="cap">{"المكافآت / Récompenses"}</div>
          </div>
        </div>
      </div>
    </div>
  );
}
