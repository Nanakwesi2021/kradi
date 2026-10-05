"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { useI18n } from "@/i18n/client";

const REFRESH_BEFORE_MS = 30_000;

/**
 * Re-renders the QR page (new token) shortly before the current one expires
 * or when the customer comes back to the page. Tokens are single use, so the
 * customer can also ask for a new one after a scan.
 */
export function QrAutoRefresh({ expiresAt }: { expiresAt: string }) {
  const router = useRouter();
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  // The page renders this with key={expiresAt}: a new token remounts it, which resets `busy`.
  useEffect(() => {
    const ms = Math.max(5_000, Date.parse(expiresAt) - Date.now() - REFRESH_BEFORE_MS);
    const id = setTimeout(() => router.refresh(), ms);
    const onVisible = () => {
      if (document.visibilityState === "visible") router.refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearTimeout(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [expiresAt, router]);
  return (
    <div className="foot">
      <p className="cap" style={{ margin: 0, textAlign: "center" }}>
        {t("cust.qrSingleUse")}
      </p>
      <Button
        variant="ghost"
        loading={busy}
        onClick={() => {
          setBusy(true);
          router.refresh();
        }}
      >
        <Icon name="refresh" size={20} />
        {t("cust.qrNew")}
      </Button>
    </div>
  );
}
