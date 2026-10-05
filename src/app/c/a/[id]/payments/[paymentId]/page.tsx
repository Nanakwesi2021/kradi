import { notFound } from "next/navigation";
import { getDb } from "@/server/db/client";
import { getMyPayment } from "@/server/domain/payments";
import { orNotFound, requireActor, pageTitle } from "@/server/page";
import { PaymentStatus } from "@/features/portal/PaymentStatus";
import { uuid } from "@/lib/validation";

export const generateMetadata = pageTitle("titles.paymentStatus");
export const dynamic = "force-dynamic";

/** Return page from the provider checkout, and the place to follow a payment. */
export default async function PaymentStatusPage({ params }: { params: Promise<{ id: string; paymentId: string }> }) {
  const actor = await requireActor();
  const p = await params;
  const pid = uuid.safeParse(p.paymentId);
  if (!pid.success || !uuid.safeParse(p.id).success) notFound();
  const payment = await orNotFound(getMyPayment(await getDb(), actor, pid.data));
  if (payment.accountId !== p.id) notFound();
  return <PaymentStatus initial={payment} />;
}
