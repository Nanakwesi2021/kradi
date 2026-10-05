import { redirect } from "next/navigation";
import { getDb } from "@/server/db/client";
import { loadMerchantContext } from "@/server/auth/context";
import { requireActor, pageTitle } from "@/server/page";
import { OnboardingForm } from "@/features/onboarding/OnboardingForm";

export const generateMetadata = pageTitle("titles.onboarding");

export default async function Onboarding() {
  const actor = await requireActor();
  if (await loadMerchantContext(await getDb(), actor)) redirect("/m");
  return (
    <main id="main" className="app">
      <OnboardingForm />
    </main>
  );
}
