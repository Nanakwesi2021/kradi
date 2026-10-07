import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getDb } from "@/server/db/client";
import { getT } from "@/server/page";
import { publicProfile } from "@/server/network/directory";
import type { TKey } from "@/i18n/translate";

export const dynamic = "force-dynamic";

/** Index only when the merchant chose it (§55): every other page of KREDI is noindex (root layout). */
export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const p = await publicProfile(await getDb(), (await params).slug);
  if (!p) return { title: "KREDI", robots: { index: false, follow: false } };
  return {
    title: `${p.name} · ${p.city}`,
    description: [p.area, p.city].filter(Boolean).join(", "),
    robots: { index: p.indexable, follow: false },
  };
}

/** Public shop profile: only the opted-in public fields; no financial or customer information exists to show. */
export default async function PublicShop({ params }: { params: Promise<{ slug: string }> }) {
  const p = await publicProfile(await getDb(), (await params).slug);
  if (!p) notFound();
  const t = await getT();
  const ld = { "@context": "https://schema.org", "@type": "LocalBusiness", name: p.name, address: { "@type": "PostalAddress", addressLocality: p.city, ...(p.area ? { streetAddress: p.area } : {}) }, ...(p.openingHours ? { openingHours: p.openingHours } : {}) };
  return (
    <div className="app">
      <main id="main" className="app-main">
        <div className="scroll" style={{ gap: 12, paddingTop: 24 }}>
          <h1 className="h1" style={{ margin: 0 }}>{p.name}</h1>
          <p className="t2" style={{ margin: 0 }}>{t(`net.cat_${p.category}` as TKey)} · {[p.area, p.city].filter(Boolean).join(", ")}</p>
          {p.openingHours ? <p className="cap" style={{ margin: 0 }}>{p.openingHours}</p> : null}
          {p.services.length ? (
            <ul style={{ margin: 0, paddingInlineStart: 18 }}>
              {p.services.map((s) => <li key={s}>{t(`net.svc_${s}` as TKey)}</li>)}
            </ul>
          ) : null}
          {p.indexable ? <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(ld).replace(/</g, "\\u003c") }} /> : null}
        </div>
      </main>
    </div>
  );
}
