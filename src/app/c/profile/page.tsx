import { Header } from "@/components/ui/Header";
import { getT, requireActor, pageTitle } from "@/server/page";
import { LanguageSwitch, LogoutButton } from "@/features/shell/AccountControls";
import { formatPhoneDisplay } from "@/lib/phone";
import { getDb } from "@/server/db/client";
import { getMyPreferences } from "@/server/domain/portal";
import { SmsPreference } from "@/features/portal/SmsPreference";
import { ChannelPreference } from "@/features/portal/ChannelPreference";

export const generateMetadata = pageTitle("titles.myProfile");

export default async function CustomerProfile() {
  const actor = await requireActor();
  const t = await getT();
  const prefs = await getMyPreferences(await getDb(), actor);
  return (
    <>
      <Header title={t("cust.profile")} backHref="/c" backLabel={t("common.back")} />
      <div className="scroll" style={{ gap: 14 }}>
        <div className="card pad">
          <bdi dir="ltr" className="t1 num">
            {formatPhoneDisplay(actor.phone)}
          </bdi>
        </div>
        <div className="card pad stack-sm">
          <p className="lbl" style={{ margin: 0 }}>
            {t("language.label")}
          </p>
          <LanguageSwitch />
        </div>
        {prefs ? (
          <div className="card pad stack-sm">
            <p className="lbl" style={{ margin: 0 }}>
              {t("cust.smsTitle")}
            </p>
            <SmsPreference initialOptOut={prefs.smsOptOut} />
            <ChannelPreference current={prefs.preferredChannel} available={prefs.availableChannels} />
          </div>
        ) : null}
        <div className="list">
          <a className="row" href="/c/network">
            <span className="grow t2" style={{ color: "var(--ink)" }}>{t("cnet.title")}</span>
          </a>
        </div>
        <div className="list">
          <LogoutButton />
        </div>
      </div>
    </>
  );
}
