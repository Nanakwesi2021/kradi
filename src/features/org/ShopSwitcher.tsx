"use client";

import { useId, useState } from "react";
import { api } from "@/client/api";
import { Icon } from "@/components/ui/Icon";
import { Sheet } from "@/components/ui/Sheet";
import { useToast } from "@/components/ui/Toast";
import { useI18n } from "@/i18n/client";
import type { TKey } from "@/i18n/translate";

export interface SwitchableShop {
  shopId: string;
  name: string;
  role: string;
}

/**
 * Shop switcher (Phase 13 §19). Rendered only when the person works in more
 * than one shop. The server checks the membership and stores the choice on
 * the session; the page then reloads so the offline queue, cached balances
 * and every screen belong to the chosen shop. Operations waiting for the
 * previous shop stay with it.
 */
export function ShopSwitcher({ shops, currentId, variant = "title" }: { shops: SwitchableShop[]; currentId: string; variant?: "title" | "row" }) {
  const { t } = useI18n();
  const toast = useToast();
  const titleId = useId();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const current = shops.find((s) => s.shopId === currentId);

  const choose = async (s: SwitchableShop) => {
    if (s.shopId === currentId) return setOpen(false);
    setBusy(s.shopId);
    const r = await api<{ name: string }>("/api/me/active-shop", { body: { shopId: s.shopId } });
    setBusy(null);
    if (!r.ok) return toast(r.message ?? t(`errors.${r.code}`), "error");
    toast(t("org.switched", { name: s.name }));
    // A full reload on purpose: the offline queue, cached balances and every screen restart in the chosen shop.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.assign("/m");
  };

  return (
    <>
      {variant === "title" ? (
        <button type="button" onClick={() => setOpen(true)} aria-haspopup="dialog" aria-label={`${t("org.currentShop")}: ${current?.name ?? ""}. ${t("org.switchShop")}`} style={{ all: "unset", cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 4, maxWidth: "100%" }}>
          <span className="title" style={{ padding: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            <bdi>{current?.name}</bdi>
          </span>
          <Icon name="chev" size={18} />
        </button>
      ) : (
        <button type="button" className="row" onClick={() => setOpen(true)} aria-haspopup="dialog" style={{ width: "100%", textAlign: "start" }}>
          <span className="ic-c bg-neutral">
            <Icon name="store" size={20} />
          </span>
          <div className="grow">
            <div className="t1">{t("org.switchShop")}</div>
            <div className="cap">{current?.name}</div>
          </div>
          <span className="cap">
            <Icon name="chev" size={18} />
          </span>
        </button>
      )}
      {open ? (
        <Sheet open onClose={() => !busy && setOpen(false)} labelledBy={titleId} busy={Boolean(busy)}>
          <h2 className="h2" id={titleId}>
            {t("org.switchTitle")}
          </h2>
          <div className="list" role="radiogroup" aria-labelledby={titleId}>
            {shops.map((s) => (
              <button
                key={s.shopId}
                type="button"
                role="radio"
                aria-checked={s.shopId === currentId}
                className="row"
                onClick={() => void choose(s)}
                disabled={Boolean(busy)}
                style={{ width: "100%", textAlign: "start" }}
              >
                <span className={`ic-c ${s.shopId === currentId ? "bg-pay" : "bg-neutral"}`}>
                  <Icon name={s.shopId === currentId ? "check" : "store"} size={20} />
                </span>
                <div className="grow">
                  <div className="t1">
                    <bdi>{s.name}</bdi>
                  </div>
                  <div className="cap">{t(`org.role_${s.role}` as TKey)}</div>
                </div>
                {busy === s.shopId ? <span className="spin" aria-hidden="true" /> : null}
              </button>
            ))}
          </div>
          <p className="cap" style={{ margin: 0 }}>
            {t("org.pendingOtherShop")}
          </p>
        </Sheet>
      ) : null}
    </>
  );
}
