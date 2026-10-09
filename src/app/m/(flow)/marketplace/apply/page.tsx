import { Header } from "@/components/ui/Header";
import { requireMerchant, pageTitle, getT } from "@/server/page";
import { getDb } from "@/server/db/client";
import { listCategories } from "@/server/marketplace/catalog";
import { getProviderByMerchant } from "@/server/marketplace/provider";
import { ProviderApplyClient } from "@/features/marketplace/ProviderApplyClient";

export const generateMetadata = pageTitle("titles.marketplace_apply");
export const dynamic = "force-dynamic";

export default async function ProviderApplyPage() {
  const ctx = await requireMerchant();
  const db = await getDb();
  const t = await getT();

  const [categories, existingProvider] = await Promise.all([
    listCategories(db),
    getProviderByMerchant(db, ctx.shop.merchantId),
  ]);

  return (
    <>
      <Header title={t("marketplace.joinEcosystem")} backHref="/m/marketplace" backLabel={t("marketplace.title")} />
      <ProviderApplyClient
        categories={categories}
        existingProvider={existingProvider}
      />
    </>
  );
}
