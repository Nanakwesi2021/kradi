import { Money } from "@/components/ui/Money";
import type { Locale } from "@/i18n/config";
import type { BadgeTone } from "@/components/ui/Badge";

/** Admin timestamps: unambiguous YYYY-MM-DD HH:mm in the reporting timezone, never reordered in Arabic. */
export function When({ at, tz }: { at: Date | string | null | undefined; tz: string }) {
  if (!at) return <span>—</span>;
  const d = new Date(at);
  const s = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d).replace(",", "");
  return (
    <bdi dir="ltr" className="num">
      <time dateTime={d.toISOString()}>{s}</time>
    </bdi>
  );
}

export function Mad({ minor, locale }: { minor: number | string | null | undefined; locale: Locale }) {
  if (minor === null || minor === undefined) return <span>—</span>;
  return <Money minor={Number(minor)} locale={locale} />;
}

export function Ref({ children }: { children: React.ReactNode }) {
  return (
    <bdi dir="ltr" className="mono">
      {children}
    </bdi>
  );
}

export const statusTone = (s: string): BadgeTone =>
  ["active", "succeeded", "applied", "delivered", "sent", "resolved", "executed", "posted", "HEALTHY", "MATCH", "operational", "closed"].includes(s)
    ? "pay"
    : ["suspended", "failed", "rejected", "deactivated", "CRITICAL", "MISMATCH", "urgent", "p1", "expired"].includes(s)
      ? "err"
      : ["restricted", "pending", "needs_review", "WARNING", "DEGRADED", "high", "p2", "retrying", "processing", "in_progress", "waiting_for_user", "waiting_for_provider", "MISSING_PROVIDER_RECORD", "MISSING_KREDI_RECORD"].includes(s)
        ? "warn"
        : "neutral";
