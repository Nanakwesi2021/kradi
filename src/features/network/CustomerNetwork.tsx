"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/client/api";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/components/ui/Toast";
import { useI18n } from "@/i18n/client";
import type { TKey } from "@/i18n/translate";

export interface MyShop {
  shopId: string;
  shopName: string;
  area: string | null;
  how: "network" | "added_by_shop";
  sharing: "granted" | "revoked" | "default";
}

/** Customer control centre (Phase 19 §46): each shop, what it receives, withdraw. Never hidden behind menus. */
export function CustomerNetwork({ shops }: { shops: MyShop[] }) {
  const { t } = useI18n();
  const toast = useToast();
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const revoke = async (s: MyShop) => {
    if (!window.confirm(t("cnet.revokeConfirm", { shop: s.shopName }))) return;
    setBusy(s.shopId);
    const r = await api("/api/me/network/revoke", { body: { shopId: s.shopId, confirm: true } });
    setBusy(null);
    if (r.ok) {
      toast(t("cnet.revoked"));
      router.refresh();
    } else toast(r.network ? t("errors.NETWORK") : t(`errors.${r.code}` as TKey), "error");
  };
  if (!shops.length) return <p className="cap">{t("cnet.none")}</p>;
  return (
    <ul className="list" style={{ listStyle: "none", padding: 0, margin: 0 }}>
      {shops.map((s) => (
        <li key={s.shopId} className="card pad stack-sm" style={{ gap: 6 }}>
          <div className="between" style={{ gap: 8 }}>
            <strong className="t1">{s.shopName}</strong>
            <span className="cap">{t(s.how === "network" ? "cnet.howNetwork" : "cnet.howAdded")}</span>
          </div>
          <p className="t2" style={{ margin: 0 }}>{t(s.sharing === "revoked" ? "cnet.sharingRevoked" : "cnet.sharingOn")}</p>
          {s.sharing !== "revoked" ? (
            <Button variant="ghost" size="sm" loading={busy === s.shopId} onClick={() => void revoke(s)}>
              {t("cnet.revoke")}
            </Button>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
