import { Icon } from "@/components/ui/Icon";
import { getT, pageTitle } from "@/server/page";
import { LanguageButtons } from "@/features/auth/LanguageButtons";

export const generateMetadata = pageTitle("titles.welcome");

/** M01: language first, three promises, no jargon. */
export default async function Welcome({ searchParams }: { searchParams: Promise<{ intent?: string }> }) {
  const t = await getT();
  const intent = (await searchParams).intent === "customer" ? "customer" : "merchant";
  const points: { icon: "check" | "wifioff" | "msg"; cls: string; text: string }[] = [
    { icon: "check", cls: "c-pay", text: t("welcome.point1") },
    { icon: "wifioff", cls: "c-sync", text: t("welcome.point2") },
    { icon: "msg", cls: "", text: t("welcome.point3") },
  ];
  return (
    <main id="main" className="app">
      <div className="stack" style={{ padding: "64px 24px 0", gap: 28, flex: 1 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span style={{ width: 44, height: 44, borderRadius: 10, background: "var(--ink)", color: "#fff", display: "flex", alignItems: "center", justifyContent: "center" }}>
            <Icon name="book" size={24} />
          </span>
          <span style={{ fontSize: 22, fontWeight: 700, letterSpacing: "0.02em" }}>{t("brand.name")}</span>
        </div>
        <h1 className="h1" style={{ fontSize: 32 }}>
          {t("welcome.title")}
        </h1>
        <p className="p" style={{ fontSize: 17 }}>
          {t("welcome.subtitle")}
        </p>
        <ul className="list" style={{ margin: 0, padding: 0, listStyle: "none" }}>
          {points.map((p) => (
            <li key={p.text} className="row static">
              <Icon name={p.icon} size={20} className={p.cls} />
              <span className="t2" style={{ color: "var(--ink)" }}>
                {p.text}
              </span>
            </li>
          ))}
        </ul>
      </div>
      <LanguageButtons intent={intent} label={t("welcome.chooseLanguage")} />
    </main>
  );
}
