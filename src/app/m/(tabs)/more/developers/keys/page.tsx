import { Header } from "@/components/ui/Header";
import { Forbidden } from "@/components/ui/Forbidden";
import { getDb } from "@/server/db/client";
import { listApiKeys } from "@/server/auth/api_keys";
import { getLocale, getT, merchantCan, pageTitle } from "@/server/page";
import { formatWhen } from "@/lib/dates";
import { CreateKeyForm, RevokeKeyButton } from "@/features/developers/DeveloperForms";
import type { TKey } from "@/i18n/translate";

export const generateMetadata = pageTitle("dev.keys");

export default async function ApiKeysPage() {
  const { ctx, allowed } = await merchantCan("integrations.manage");
  const t = await getT();
  if (!allowed) return <Forbidden title={t("states.forbiddenTitle")} body={t("states.forbiddenBody")} backHref="/m/more" backLabel={t("common.back")} />;
  const [keys, locale] = await Promise.all([listApiKeys(await getDb(), ctx), getLocale()]);
  return (
    <>
      <Header title={t("dev.keys")} backHref="/m/more/developers" backLabel={t("common.back")} />
      <div className="scroll" style={{ gap: 14 }}>
        {keys.length === 0 ? <div className="card pad cap">{t("dev.noKeys")}</div> : null}
        {keys.map((k) => (
          <div key={k.id} className="card pad stack-sm">
            <div className="between">
              <div className="t1">{k.name}</div>
              <span className={`badge ${k.status === "active" ? "ok" : "err"}`}>{k.status === "active" ? t("dev.active") : t("dev.revoked")}</span>
            </div>
            <div className="cap" dir="ltr">
              {t("dev.keyPrefix", { prefix: `${k.keyPrefix}…` })}
            </div>
            <div className="cap">{k.scopes.map((s) => t(`dev.scope_${s.replace(":", "_")}` as TKey)).join(" · ")}</div>
            <div className="cap">{k.lastUsedAt ? t("dev.lastUsed", { when: formatWhen(k.lastUsedAt, locale) }) : t("dev.neverUsed")}</div>
            {k.status === "active" ? <RevokeKeyButton id={k.id} /> : null}
          </div>
        ))}
        <CreateKeyForm />
      </div>
    </>
  );
}
