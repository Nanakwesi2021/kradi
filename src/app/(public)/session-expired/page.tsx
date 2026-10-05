import { LinkButton } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { getT, pageTitle } from "@/server/page";

export const generateMetadata = pageTitle("titles.sessionExpired");

/** S04. Queued offline operations live in IndexedDB and survive re-authentication. */
export default async function SessionExpired() {
  const t = await getT();
  return (
    <main id="main" className="app">
      <div className="center-col">
        <span className="ic-c ic-xl bg-neutral">
          <Icon name="lock" size={34} />
        </span>
        <h1 className="h2">{t("auth.sessionExpiredTitle")}</h1>
        <p className="p" style={{ maxWidth: 300 }}>
          {t("auth.sessionExpiredBody")}
        </p>
        <div className="card pad" style={{ display: "flex", gap: 10, textAlign: "start" }}>
          <Icon name="shield" className="c-pay" />
          <span className="t2" style={{ color: "var(--ink)" }}>
            {t("auth.pendingKept")}
          </span>
        </div>
        <div style={{ width: "100%", maxWidth: 320 }}>
          <LinkButton href="/login">{t("auth.reconnect")}</LinkButton>
        </div>
      </div>
    </main>
  );
}
