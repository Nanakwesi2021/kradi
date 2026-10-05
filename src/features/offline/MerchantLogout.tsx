"use client";

import { useState } from "react";
import { api } from "@/client/api";
import { useSync } from "@/client/offline/SyncProvider";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { Sheet } from "@/components/ui/Sheet";
import { useI18n } from "@/i18n/client";

/**
 * Merchant sign-out (Phase 6 §40). Unsent operations are never deleted by a
 * sign-out: they stay on this phone, visible and sendable only by the same
 * user in the same shop. Read snapshots (customer names, last known
 * balances) of this user are wiped so the next person on a shared phone sees
 * nothing of them. The merchant is told before leaving with work unsent.
 */
export function MerchantLogout() {
  const { t } = useI18n();
  const { pendingCount, attentionCount, prepareLogout } = useSync();
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const unsent = pendingCount + attentionCount;

  const out = async () => {
    setBusy(true);
    await prepareLogout().catch(() => undefined);
    await api("/api/auth/logout", { body: {} });
    // Full reload on purpose: drops every piece of client state from the signed-out session.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.assign("/welcome");
  };

  return (
    <>
      <button type="button" className="row" disabled={busy} onClick={() => (unsent > 0 ? setAsking(true) : void out())}>
        <span className="ic-c bg-neutral">
          <Icon name="logout" size={20} />
        </span>
        <span className="grow t1">{t("auth.logout")}</span>
      </button>
      {asking ? (
        <Sheet open onClose={() => setAsking(false)} labelledBy="logout-pending" busy={busy}>
          <h2 className="h2" id="logout-pending">
            {unsent === 1 ? t("offline.logoutPendingTitleOne") : t("offline.logoutPendingTitle", { n: unsent })}
          </h2>
          <p className="t2" style={{ margin: 0 }}>
            {t("offline.logoutPendingBody")}
          </p>
          <Button onClick={() => setAsking(false)}>{t("offline.stay")}</Button>
          <Button variant="ghost" loading={busy} onClick={() => void out()}>
            {t("offline.logoutAnyway")}
          </Button>
        </Sheet>
      ) : null}
    </>
  );
}
