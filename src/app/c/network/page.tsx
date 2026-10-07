import { Header } from "@/components/ui/Header";
import { getT, requireActor, pageTitle } from "@/server/page";
import { getDb } from "@/server/db/client";
import { myNetwork } from "@/server/network/connections";
import { CustomerNetwork } from "@/features/network/CustomerNetwork";
import type { TKey } from "@/i18n/translate";

export const generateMetadata = pageTitle("cnet.title");
export const dynamic = "force-dynamic";

/** Customer control centre: shops, what each receives, consent history, recent accesses, export. */
export default async function MyNetwork() {
  const actor = await requireActor();
  const t = await getT();
  const n = await myNetwork(await getDb(), actor);
  const shopName = (id: string | null) => n.shops.find((s) => s.shopId === id)?.shopName ?? "—";
  return (
    <>
      <Header title={t("cnet.title")} backHref="/c/profile" backLabel={t("common.back")} />
      <div className="scroll" style={{ gap: 14 }}>
        <p className="t2" style={{ margin: 0 }}>{t("cnet.intro")}</p>
        <CustomerNetwork shops={n.shops.map((s) => ({ shopId: s.shopId, shopName: s.shopName, area: s.area, how: s.how as "network" | "added_by_shop", sharing: s.sharing as "granted" | "revoked" | "default" }))} />
        <section className="card pad stack-sm" aria-labelledby="cn-hist">
          <h2 id="cn-hist" className="t1" style={{ margin: 0 }}>{t("cnet.history")}</h2>
          {n.consentHistory.length ? (
            <ul style={{ margin: 0, paddingInlineStart: 18 }}>
              {n.consentHistory.map((h, i) => (
                <li key={i} className="t2">
                  {t(`cnet.ev_${h.event}` as TKey, { shop: shopName(h.shopId) })} · <bdi dir="ltr" className="cap">{new Date(h.at).toISOString().slice(0, 16).replace("T", " ")}</bdi>
                </li>
              ))}
            </ul>
          ) : (
            <p className="cap" style={{ margin: 0 }}>{t("cnet.noHistory")}</p>
          )}
        </section>
        <section className="card pad stack-sm" aria-labelledby="cn-acc">
          <h2 id="cn-acc" className="t1" style={{ margin: 0 }}>{t("cnet.accesses")}</h2>
          {n.accessLog.length ? (
            <ul style={{ margin: 0, paddingInlineStart: 18 }}>
              {n.accessLog.map((a, i) => (
                <li key={i} className="t2">
                  {t(`cnet.acc_${a.actorType}` as TKey, { shop: shopName(a.shopId) })} · <bdi dir="ltr" className="cap">{new Date(a.at).toISOString().slice(0, 16).replace("T", " ")}</bdi>
                </li>
              ))}
            </ul>
          ) : (
            <p className="cap" style={{ margin: 0 }}>{t("cnet.noAccesses")}</p>
          )}
        </section>
        <section className="card pad stack-sm" aria-labelledby="cn-exp">
          <h2 id="cn-exp" className="t1" style={{ margin: 0 }}>{t("cnet.export")}</h2>
          <p className="cap" style={{ margin: 0 }}>{t("cnet.exportHelp")}</p>
          <a className="btn b-ghost" href="/api/me/export" download>{t("cnet.exportButton")}</a>
        </section>
      </div>
    </>
  );
}
