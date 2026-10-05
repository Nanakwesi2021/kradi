import { notFound } from "next/navigation";
import { getDb } from "@/server/db/client";
import { requireOwnAccount } from "@/server/domain/portal";
import { getPaymentProvider } from "@/integrations/payments/provider";
import { orNotFound, requireActor, pageTitle } from "@/server/page";
import { CustomerPay } from "@/features/portal/CustomerPay";
import { uuid } from "@/lib/validation";

export const generateMetadata = pageTitle("titles.pay");

export default async function Pay({ params }: { params: Promise<{ id: string }> }) {
  const actor = await requireActor();
  const id = uuid.safeParse((await params).id);
  if (!id.success) notFound();
  const a = await orNotFound(requireOwnAccount(await getDb(), actor, id.data));
  const provider = getPaymentProvider();
  return <CustomerPay accountId={a.id} shopName={a.shopName} balanceMinor={a.balanceMinor} digitalAvailable={provider !== null} testMode={provider?.testMode ?? false} />;
}
