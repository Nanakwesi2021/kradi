import { redirect } from "next/navigation";
import { getActor, getT, pageTitle } from "@/server/page";
import { LoginFlow } from "@/features/auth/LoginFlow";

export const generateMetadata = pageTitle("titles.login");

/** M02 + M03: phone then SMS code (C01 for customers with ?intent=customer). */
export default async function Login({ searchParams }: { searchParams: Promise<{ intent?: string }> }) {
  if (await getActor()) redirect("/");
  const t = await getT();
  const intent = (await searchParams).intent === "customer" ? "customer" : "merchant";
  return (
    <main id="main" className="app">
      <LoginFlow intent={intent} termsText={t("auth.terms")} />
    </main>
  );
}
