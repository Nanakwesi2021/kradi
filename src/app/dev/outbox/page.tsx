import { notFound } from "next/navigation";
import { desc } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { devOutbox } from "@/server/db/schema";
import { formatWhen } from "@/lib/dates";

export const dynamic = "force-dynamic";
export const metadata = { title: "Dev outbox" };

/**
 * DEVELOPMENT ONLY. Shows the SMS that the dev-outbox provider "sent"
 * (e.g. OTP codes) because no real SMS provider is integrated yet.
 * Returns 404 in production builds.
 */
export default async function DevOutbox() {
  if (process.env.NODE_ENV === "production") notFound();
  const rows = await (await getDb()).select().from(devOutbox).orderBy(desc(devOutbox.createdAt)).limit(30);
  return (
    <main id="main" className="app">
      <header className="top pad-start">
        <h1>Dev outbox (SMS)</h1>
      </header>
      <div className="scroll">
        <p className="banner bg-warn rounded">Développement uniquement. Indisponible en production.</p>
        <div className="list">
          {rows.length === 0 ? <p className="pad t2">Aucun message.</p> : null}
          {rows.map((r) => (
            <div key={r.id} className="row static" style={{ alignItems: "flex-start" }}>
              <div className="grow">
                <div className="t1 num" dir="ltr">
                  {r.recipientPhone}
                </div>
                <div className="t2" style={{ whiteSpace: "normal" }}>
                  {r.body}
                </div>
                <div className="cap">{formatWhen(r.createdAt, "fr")}</div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </main>
  );
}
