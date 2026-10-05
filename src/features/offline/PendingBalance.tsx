"use client";

import Link from "next/link";
import { useSync } from "@/client/offline/SyncProvider";
import { balanceView } from "@/client/offline/model";
import { Money } from "@/components/ui/Money";
import { useI18n } from "@/i18n/client";
import { formatMoney } from "@/lib/money";

/**
 * Phase 6 §29: under the server balance of a customer, what this phone still
 * holds for them. "Confirmed" is the server's figure; the estimate is only
 * what it would become if every waiting operation is accepted. Renders
 * nothing when nothing is waiting.
 */
export function PendingBalance({ accountId, confirmedMinor }: { accountId: string; confirmedMinor: number }) {
  const { ops } = useSync();
  const { t, locale } = useI18n();
  const v = balanceView(confirmedMinor, ops, accountId);
  if (v.pendingCount === 0) return null;
  const sign = v.pendingMinor < 0 ? "-" : "+";
  return (
    <Link href="/m/sync" className="card" style={{ display: "block", padding: "4px 16px", textAlign: "start", textDecoration: "none", color: "inherit", width: "100%" }}>
      <div className="kv">
        <span className="k">{t("offline.confirmedBalance")}</span>
        <Money minor={v.confirmedMinor} locale={locale} className="t1" />
      </div>
      <div className="kv">
        <span className="k">{t("offline.pendingChanges")}</span>
        <span className="t1 c-sync">{`${sign}${formatMoney(Math.abs(v.pendingMinor), locale)}`}</span>
      </div>
      <div className="kv">
        <span style={{ fontWeight: 600 }}>{t("offline.estimatedAfterSync")}</span>
        <Money minor={v.estimatedMinor} locale={locale} className="t1" />
      </div>
    </Link>
  );
}
