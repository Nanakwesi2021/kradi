import { notFound } from "next/navigation";
import { getDb } from "@/server/db/client";
import { getAccount } from "@/server/domain/customers";
import { orNotFound, requireMerchant, pageTitle } from "@/server/page";
import { PaymentScreen } from "@/features/customers/PaymentScreen";
import { uuid } from "@/lib/validation";

export const generateMetadata = pageTitle("titles.payment");

export default async function Pay({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireMerchant();
  const id = uuid.safeParse((await params).id);
  if (!id.success) notFound();
  const a = await orNotFound(getAccount(await getDb(), ctx, id.data));
  return <PaymentScreen accountId={a.id} name={a.name} balanceMinor={a.balanceMinor} />;
}
