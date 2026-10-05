import { getDb } from "@/server/db/client";
import { can } from "@/server/auth/permissions";
import { getAccount } from "@/server/domain/customers";
import { orNotFound, requireMerchant, pageTitle } from "@/server/page";
import { SaleScreen } from "@/features/sale/SaleScreen";
import { uuid } from "@/lib/validation";

export const generateMetadata = pageTitle("titles.newSale");

const intParam = (v: string | undefined) => {
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
};

export default async function Sale({ searchParams }: { searchParams: Promise<{ account?: string; amount?: string; note?: string }> }) {
  const ctx = await requireMerchant();
  const sp = await searchParams;
  const accountId = uuid.safeParse(sp.account);
  const account = accountId.success ? await orNotFound(getAccount(await getDb(), ctx, accountId.data)) : null;
  // A customer created offline exists only on the device: the client resolves it.
  const local = /^local:[0-9a-f-]{36}$/.test(sp.account ?? "") ? sp.account : undefined;
  return (
    <SaleScreen
      account={account}
      localAccountId={local}
      defaultLimitMinor={ctx.shop.defaultCreditLimitMinor}
      initialMinor={intParam(sp.amount)}
      initialNote={(sp.note ?? "").slice(0, 140)}
      maxMinor={ctx.shop.maxTransactionMinor}
      canOverride={can(ctx.role, "credit.overLimit") && ctx.shop.allowOwnerOverLimit}
      notifyDefault={ctx.shop.notifyCustomers}
      backHref={account ? `/m/customers/${account.id}` : local ? `/m/pending/${local.slice(6)}` : "/m"}
    />
  );
}
