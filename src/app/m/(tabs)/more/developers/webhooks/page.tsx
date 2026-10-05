import { Header } from "@/components/ui/Header";
import { Forbidden } from "@/components/ui/Forbidden";
import { getDb } from "@/server/db/client";
import { listWebhooks, shopDeliveries } from "@/server/webhooks/manage";
import { getLocale, getT, merchantCan, pageTitle } from "@/server/page";
import { formatWhen } from "@/lib/dates";
import { CreateWebhookForm, DeliveryAction, WebhookToggle } from "@/features/developers/DeveloperForms";
import type { TKey } from "@/i18n/translate";

export const generateMetadata = pageTitle("dev.webhooks");

export default async function WebhooksPage() {
  const { ctx, allowed } = await merchantCan("integrations.manage");
  const t = await getT();
  if (!allowed) return <Forbidden title={t("states.forbiddenTitle")} body={t("states.forbiddenBody")} backHref="/m/more" backLabel={t("common.back")} />;
  const db = await getDb();
  const [hooks, deliveries, locale] = await Promise.all([listWebhooks(db, ctx), shopDeliveries(db, ctx), getLocale()]);
  return (
    <>
      <Header title={t("dev.webhooks")} backHref="/m/more/developers" backLabel={t("common.back")} />
      <div className="scroll" style={{ gap: 14 }}>
        {hooks.length === 0 ? <div className="card pad cap">{t("dev.noWebhooks")}</div> : null}
        {hooks.map((h) => (
          <div key={h.id} className="card pad stack-sm">
            <div className="between">
              <bdi className="t1" style={{ wordBreak: "break-all" }} dir="ltr">
                {h.url}
              </bdi>
              <span className={`badge ${h.status === "active" ? "ok" : "err"}`}>{t(`dev.status_${h.status}` as TKey)}</span>
            </div>
            <WebhookToggle id={h.id} status={h.status} />
          </div>
        ))}
        <CreateWebhookForm />
        <h2 className="lbl pad">{t("dev.deliveries")}</h2>
        {deliveries.length === 0 ? <div className="card pad cap">{t("dev.noDeliveries")}</div> : null}
        <div className="list">
          {deliveries.map((d) => (
            <div key={d.id} className="row">
              <div className="grow">
                <div className="t1" dir="ltr">
                  {d.eventType}
                </div>
                <div className="cap">
                  {t(`dev.delivery_${d.status}` as TKey)} · {t("dev.attempts", { n: d.attempts })} · {formatWhen(d.createdAt, locale)}
                </div>
              </div>
              {d.status === "dead" ? <DeliveryAction id={d.id} mode="retry" /> : d.status === "delivered" ? <DeliveryAction id={d.id} mode="replay" /> : null}
            </div>
          ))}
        </div>
      </div>
    </>
  );
}
