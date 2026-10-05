import type { Locale } from "@/i18n/config";
import { translator } from "@/i18n/translate";
import { formatMoney } from "@/lib/money";

/** Credit used vs limit. Colour by threshold, always with "Disponible X / Limite Y" text. */
export function LimitBar({ balanceMinor, limitMinor, locale }: { balanceMinor: number; limitMinor: number | null; locale: Locale }) {
  const t = translator(locale);
  if (limitMinor === null) return <p className="cap" style={{ margin: 0 }}>{t("limit.unlimited")}</p>;
  // Integer percentage, clamped for display only.
  const pct = limitMinor === 0 ? 100 : Math.min(100, Math.max(0, Math.floor((balanceMinor * 100) / limitMinor)));
  const color = balanceMinor > limitMinor ? "var(--err)" : pct >= 80 ? "var(--warn)" : "var(--credit)";
  const available = Math.max(0, limitMinor - balanceMinor);
  return (
    <div className="stack-sm" style={{ gap: 6 }}>
      <div className="bar" role="img" aria-label={t("limit.usedAria", { pct })}>
        <span style={{ width: `${pct}%`, background: color }} />
      </div>
      <div className="between cap">
        <span>{t("limit.available", { amount: formatMoney(available, locale) })}</span>
        <span>{t("limit.limit", { amount: formatMoney(limitMinor, locale) })}</span>
      </div>
    </div>
  );
}
