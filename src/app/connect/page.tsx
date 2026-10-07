import { Header } from "@/components/ui/Header";
import { getActor, getT, pageTitle } from "@/server/page";
import { ConnectFlow } from "@/features/network/ConnectFlow";

export const generateMetadata = pageTitle("cnet.connectTitle");
export const dynamic = "force-dynamic";

/** Opened from a shop's connect QR or link. Outside /c so a signed-out visitor is not redirected before the token is kept. */
export default async function Connect({ searchParams }: { searchParams: Promise<{ t?: string }> }) {
  const raw = (await searchParams).t ?? null;
  const token = raw && /^[A-Za-z0-9_-]{20,64}$/.test(raw) ? raw : null;
  const t = await getT();
  const actor = await getActor();
  return (
    <div className="app">
      <main id="main" className="app-main">
        <Header title={t("cnet.connectTitle")} backHref={actor ? "/c" : "/welcome"} backLabel={t("common.back")} />
        <div className="scroll" style={{ gap: 14 }}>
          <ConnectFlow token={token} signedIn={Boolean(actor)} />
        </div>
      </main>
    </div>
  );
}
