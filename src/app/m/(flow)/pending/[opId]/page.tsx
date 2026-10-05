import { PendingReceipt } from "@/features/offline/PendingReceipt";
import { pageTitle } from "@/server/page";

export const generateMetadata = pageTitle("titles.pending");

export default async function Pending({ params }: { params: Promise<{ opId: string }> }) {
  return <PendingReceipt operationId={(await params).opId} />;
}
