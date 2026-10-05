import Link from "next/link";
import { Header } from "@/components/ui/Header";
import { Icon } from "@/components/ui/Icon";
import { Forbidden } from "@/components/ui/Forbidden";
import { getT, merchantCan, pageTitle } from "@/server/page";

export const generateMetadata = pageTitle("dev.title");

/** Developers (Phase 14): API keys and webhooks of the current shop. Owner only. */
export default async function Developers() {
  const { allowed } = await merchantCan("integrations.manage");
  const t = await getT();
  if (!allowed) return <Forbidden title={t("states.forbiddenTitle")} body={t("states.forbiddenBody")} backHref="/m/more" backLabel={t("common.back")} />;
  return (
    <>
      <Header title={t("dev.title")} backHref="/m/more" backLabel={t("common.back")} />
      <div className="scroll" style={{ gap: 14 }}>
        <p className="cap pad">{t("dev.intro")}</p>
        <div className="list">
          <Link className="row" href="/m/more/developers/keys">
            <span className="ic-c bg-neutral">
              <Icon name="lock" size={20} />
            </span>
            <div className="grow">
              <div className="t1">{t("dev.keys")}</div>
              <div className="cap">{t("dev.keysSub")}</div>
            </div>
            <span className="cap">
              <Icon name="chev" size={18} />
            </span>
          </Link>
          <Link className="row" href="/m/more/developers/webhooks">
            <span className="ic-c bg-neutral">
              <Icon name="cloud" size={20} />
            </span>
            <div className="grow">
              <div className="t1">{t("dev.webhooks")}</div>
              <div className="cap">{t("dev.webhooksSub")}</div>
            </div>
            <span className="cap">
              <Icon name="chev" size={18} />
            </span>
          </Link>
        </div>
      </div>
    </>
  );
}
