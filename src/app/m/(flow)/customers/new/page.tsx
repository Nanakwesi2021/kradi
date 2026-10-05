import { Header } from "@/components/ui/Header";
import { can } from "@/server/auth/permissions";
import { getT, requireMerchant, pageTitle } from "@/server/page";
import { NewCustomerForm } from "@/features/customers/NewCustomerForm";

export const generateMetadata = pageTitle("titles.newCustomer");

export default async function NewCustomer({ searchParams }: { searchParams: Promise<{ name?: string; amount?: string }> }) {
  const ctx = await requireMerchant();
  const t = await getT();
  const sp = await searchParams;
  const amount = Number(sp.amount);
  return (
    <>
      <Header title={t("customer.newTitle")} backHref="/m/carnet" backLabel={t("common.back")} />
      <NewCustomerForm
        defaultLimitMinor={ctx.shop.defaultCreditLimitMinor}
        canChooseLimit={can(ctx.role, "limit.change")}
        notifyDefault={ctx.shop.notifyCustomers}
        initialName={(sp.name ?? "").slice(0, 60)}
        continueAmountMinor={Number.isSafeInteger(amount) && amount > 0 ? amount : null}
      />
    </>
  );
}
