import { requireMerchant, pageTitle } from "@/server/page";
import { QrScanner } from "@/features/sale/QrScanner";

export const generateMetadata = pageTitle("titles.scan");

export default async function Scan({ searchParams }: { searchParams: Promise<{ mode?: string; amount?: string; note?: string }> }) {
  await requireMerchant();
  const sp = await searchParams;
  const amount = Number(sp.amount);
  return <QrScanner mode={sp.mode === "payment" ? "payment" : "credit"} amountMinor={Number.isSafeInteger(amount) && amount > 0 ? amount : 0} note={(sp.note ?? "").slice(0, 140)} />;
}
