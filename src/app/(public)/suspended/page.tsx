import { LinkButton } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { getT, pageTitle } from "@/server/page";

export const generateMetadata = pageTitle("titles.suspended");

/** S05. Support channel is not configured yet; the link opens the phone's SMS/email apps only once one exists. */
export default async function Suspended() {
  const t = await getT();
  return (
    <main id="main" className="app">
      <div className="center-col">
        <span className="ic-c ic-xl bg-warn">
          <Icon name="pause" size={34} />
        </span>
        <h1 className="h2">{t("states.suspendedTitle")}</h1>
        <p className="p" style={{ maxWidth: 310 }}>
          {t("states.suspendedBody")}
        </p>
        <div style={{ width: "100%", maxWidth: 320 }}>
          <LinkButton href="/" variant="ghost">
            {t("states.home")}
          </LinkButton>
        </div>
      </div>
    </main>
  );
}
