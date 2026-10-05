import { redirect } from "next/navigation";
import { getActor } from "@/server/page";
import { getDb } from "@/server/db/client";
import { loadMerchantContext } from "@/server/auth/context";
import { listMyAccounts } from "@/server/domain/portal";

/** Entry point: send each person to their own space. */
export default async function Index() {
  const actor = await getActor();
  if (!actor) redirect("/welcome");
  const db = await getDb();
  if (await loadMerchantContext(db, actor)) redirect("/m");
  if ((await listMyAccounts(db, actor)).length > 0) redirect("/c");
  redirect("/onboarding");
}
