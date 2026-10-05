"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Icon, type IconName } from "@/components/ui/Icon";
import { useI18n } from "@/i18n/client";
import { useSync } from "@/client/offline/SyncProvider";

/**
 * Application-wide network indicator (Phase 6 §5). Blue, tappable, never
 * blocking: work continues offline (Phase 1 §11.6). One persistent line, no
 * toast on every change; nothing is shown while simply online with nothing
 * waiting. Placement follows the reading direction (logical CSS), so it sits
 * correctly in Arabic.
 */
export function OfflineBanner() {
  const { indicator, pendingCount, attentionCount, blocked } = useSync();
  const { t } = useI18n();
  if (indicator === "online") return null;
  const text =
    indicator === "offline"
      ? pendingCount > 0
        ? t("offline.bannerWaiting", { n: pendingCount })
        : t("offline.banner")
      : indicator === "reconnecting"
        ? t("offline.reconnecting")
        : indicator === "degraded"
          ? t("offline.degraded")
          : indicator === "syncing"
            ? pendingCount === 1
              ? t("offline.syncingOne")
              : t("offline.syncing", { n: pendingCount })
            : blocked === "auth"
              ? t("offline.blockedAuth", { n: pendingCount })
              : blocked === "version"
                ? t("offline.blockedVersion")
                : attentionCount === 1
                  ? t("offline.needsAttentionOne")
                  : t("offline.needsAttentionN", { n: attentionCount });
  const tone = indicator === "sync_error" ? "bg-warn" : "bg-sync";
  const icon = indicator === "offline" ? "wifioff" : indicator === "sync_error" ? "alert" : "refresh";
  return (
    <Link href="/m/sync" className={`banner ${tone}`} role="status" aria-live="polite" data-network={indicator}>
      <Icon name={icon} size={20} />
      <span className="sr-only">{t(`offline.indicator_${indicator}`)}: </span>
      <span className="grow">{text}</span>
      <Icon name="chev" size={18} />
    </Link>
  );
}

/** Header sync state: green cloud = synced, blue clock + count = waiting, red alert = needs attention. */
export function SyncIndicator() {
  const { pendingCount, attentionCount, indicator } = useSync();
  const { t } = useI18n();
  const waiting = pendingCount + attentionCount;
  const label = `${t(`offline.indicator_${indicator}`)} · ${waiting === 1 ? t("home.pendingOpsOne") : waiting > 0 ? t("home.pendingOps", { n: waiting }) : t("home.synced")}`;
  return (
    <Link className="ib" href="/m/sync" aria-label={label}>
      <span className={attentionCount > 0 ? "c-err" : waiting > 0 || indicator === "offline" ? "c-sync" : "c-pay"}>
        <Icon name={attentionCount > 0 ? "alert" : indicator === "offline" ? "wifioff" : waiting > 0 ? "clock" : "cloud"} size={24} />
      </span>
      {waiting > 0 ? (
        <span className="dot" aria-hidden="true">
          {waiting}
        </span>
      ) : null}
    </Link>
  );
}

const TABS: { href: string; icon: IconName; key: "home" | "carnet" | "activity" | "more"; match: (p: string) => boolean }[] = [
  { href: "/m", icon: "home", key: "home", match: (p) => p === "/m" },
  { href: "/m/carnet", icon: "book", key: "carnet", match: (p) => p.startsWith("/m/carnet") },
  { href: "/m/activity", icon: "activity", key: "activity", match: (p) => p.startsWith("/m/activity") },
  { href: "/m/more", icon: "more", key: "more", match: (p) => p.startsWith("/m/more") || p.startsWith("/m/sync") },
];

/** 4 tabs + central "Vente" action (Phase 1 decision D-02). */
export function BottomNav() {
  const pathname = usePathname();
  const { t } = useI18n();
  const tab = (i: number) => {
    const x = TABS[i]!;
    return (
      <Link href={x.href} aria-current={x.match(pathname) ? "page" : undefined}>
        <Icon name={x.icon} size={24} />
        <span>{t(`nav.${x.key}`)}</span>
      </Link>
    );
  };
  return (
    <nav className="nav" aria-label={t("common.mainNav")}>
      {tab(0)}
      {tab(1)}
      <Link href="/m/sale">
        <span className="f">
          <Icon name="plus" size={30} stroke={2.4} />
        </span>
        <span>{t("nav.sale")}</span>
      </Link>
      {tab(2)}
      {tab(3)}
    </nav>
  );
}
