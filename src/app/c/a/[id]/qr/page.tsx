import { notFound } from "next/navigation";
import QRCode from "qrcode";
import { Header } from "@/components/ui/Header";
import { Icon } from "@/components/ui/Icon";
import { getDb } from "@/server/db/client";
import { issueCustomerQr } from "@/server/domain/qr";
import { requireOwnAccount } from "@/server/domain/portal";
import { getT, orNotFound, requireActor, pageTitle } from "@/server/page";
import { formatTime } from "@/lib/dates";
import { uuid } from "@/lib/validation";
import { QrAutoRefresh } from "@/features/portal/QrAutoRefresh";

export const generateMetadata = pageTitle("titles.myQr");
export const dynamic = "force-dynamic";

/** C09: opaque, short-lived token rendered server-side; refreshes itself before it expires. */
export default async function MyQr({ params }: { params: Promise<{ id: string }> }) {
  const actor = await requireActor();
  const id = uuid.safeParse((await params).id);
  if (!id.success) notFound();
  const t = await getT();
  const db = await getDb();
  const account = await orNotFound(requireOwnAccount(db, actor, id.data));
  const qr = await issueCustomerQr(db, actor, account.id);
  const svg = await QRCode.toString(qr.payload, { type: "svg", errorCorrectionLevel: "M", margin: 1, color: { dark: "#15201B", light: "#FFFFFF" } });
  return (
    <>
      <Header title={t("cust.myQr")} backHref={`/c/a/${account.id}`} backLabel={t("common.back")} />
      <div className="scroll" style={{ alignItems: "center", textAlign: "center", gap: 18, paddingTop: 16 }}>
        <div className="card" style={{ padding: 20, width: 280 }} role="img" aria-label={t("cust.myQr")} dangerouslySetInnerHTML={{ __html: svg }} />
        <div>
          <div className="h2">{account.name}</div>
          <div className="cap">{t("cust.customerOf", { shop: account.shopName })}</div>
        </div>
        <p className="p">{t("cust.qrHelp")}</p>
        <p className="cap" style={{ margin: 0 }}>
          {t("cust.qrExpires", { time: formatTime(qr.expiresAt) })}
        </p>
        <div className="card pad" style={{ display: "flex", gap: 10, textAlign: "start", width: "100%" }}>
          <Icon name="shield" className="c-pay" />
          <span className="t2" style={{ color: "var(--ink)" }}>
            {t("cust.qrPrivacy")}
          </span>
        </div>
      </div>
      <QrAutoRefresh key={qr.expiresAt} expiresAt={qr.expiresAt} />
    </>
  );
}
