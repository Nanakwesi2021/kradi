import { requireActor } from "@/server/page";

/** Customer space: any verified phone; each page checks the account belongs to that phone. */
export default async function CustomerLayout({ children }: { children: React.ReactNode }) {
  await requireActor();
  return (
    <div className="app">
      <main id="main" className="app-main">
        {children}
      </main>
    </div>
  );
}
