import { redirect } from "next/navigation";
import { getDb } from "@/server/db/client";
import { can } from "@/server/auth/permissions";
import { getAccount, recentAccounts } from "@/server/domain/customers";
import { requireMerchant, pageTitle } from "@/server/page";
import { CustomerPicker } from "@/features/sale/CustomerPicker";
import { uuid } from "@/lib/validation";
import { AppError } from "@/server/errors";

export const generateMetadata = pageTitle("titles.chooseCustomer");

/** M07 (+ M08 sheet). ?mode=payment for "Paiement" from Home; ?account= after a QR scan. */
export default async function PickCustomer({
  searchParams,
}: {
  searchParams: Promise<{ amount?: string; note?: string; mode?: string; account?: string }>;
}) {
  const ctx = await requireMerchant();
  const sp = await searchParams;
  const mode = sp.mode === "payment" ? "payment" : "credit";
  const amount = Number(sp.amount);
  if (mode === "credit" && !(Number.isSafeInteger(amount) && amount > 0)) redirect("/m/sale");
  const db = await getDb();
  const id = uuid.safeParse(sp.account);
  let preselected = null;
  if (id.success) {
    try {
      preselected = await getAccount(db, ctx, id.data);
    } catch (e) {
      if (!(e instanceof AppError && e.code === "NOT_FOUND")) throw e;
    }
  }
  if (preselected && mode === "payment") redirect(`/m/customers/${preselected.id}/pay`);
  return (
    <CustomerPicker
      mode={mode}
      amountMinor={mode === "credit" ? amount : 0}
      note={(sp.note ?? "").slice(0, 140)}
      recent={await recentAccounts(db, ctx)}
      preselected={preselected}
      canOverride={can(ctx.role, "credit.overLimit") && ctx.shop.allowOwnerOverLimit}
      notifyDefault={ctx.shop.notifyCustomers}
    />
  );
}
