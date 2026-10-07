import { headers } from "next/headers";
import QRCode from "qrcode";
import Link from "next/link";
import { Header } from "@/components/ui/Header";
import { getT, requireMerchant, pageTitle } from "@/server/page";
import { getDb } from "@/server/db/client";
import { issueConnectInvitation } from "@/server/network/connections";
import { AppError } from "@/server/errors";
import { formatTime } from "@/lib/dates";

export const generateMetadata = pageTitle("net.title");
export const dynamic = "force-dynamic";

/** Connect QR: a link the customer opens with their phone camera; they confirm in their own session. */
export default async function ConnectQr({ searchParams }: { searchParams: Promise<{ mode?: string }> }) {
  const ctx = await requireMerchant();
  const t = await getT();
  const mode = (await searchParams).mode === "poster" ? "poster" : "single";
  let inv: Awaited<ReturnType<typeof issueConnectInvitation>> | null = null;
  let error: string | null = null;
  try {
    inv = await issueConnectInvitation(await getDb(), ctx, { mode });
  } catch (e) {
    error = e instanceof AppError ? e.code : "INTERNAL";
  }
  const h = await headers();
  const base = process.env.APP_URL?.replace(/\/$/, "") ?? `${h.get("x-forwarded-proto") ?? "https"}://${h.get("x-forwarded-host") ?? h.get("host")}`;
  const url = inv ? `${base}${inv.link}` : null;
  const svg = url ? await QRCode.toString(url, { type: "svg", errorCorrectionLevel: "M", margin: 1, color: { dark: "#15201B", light: "#FFFFFF" } }) : null;
  return (
    <>
      <Header title={t(mode === "poster" ? "net.qrPoster" : "net.qrSingle")} backHref="/m/more/network" backLabel={t("common.back")} />
      <div className="scroll" style={{ alignItems: "center", textAlign: "center", gap: 16, paddingTop: 16 }}>
        {svg && inv ? (
          <>
            <div className="card" style={{ padding: 20, width: 280 }} role="img" aria-label={t("net.connectTitle")} dangerouslySetInnerHTML={{ __html: svg }} />
            <p className="p">{t("net.qrShowHelp")}</p>
            <p className="cap" style={{ margin: 0 }}>{mode === "poster" ? t("net.qrPosterExpires", { date: inv.expiresAt.slice(0, 10) }) : t("net.qrSingleExpires", { time: formatTime(inv.expiresAt) })}</p>
            <Link className="btn b-ghost" href={`/m/more/network/qr?mode=${mode}`}>{t("net.qrNew")}</Link>
          </>
        ) : (
          <p className="banner bg-err rounded" role="alert">{t(`errors.${error ?? "INTERNAL"}` as Parameters<typeof t>[0])}</p>
        )}
      </div>
    </>
  );
}
