import { Header } from "@/components/ui/Header";
import { requireMerchant, pageTitle, getT } from "@/server/page";
import { getDb } from "@/server/db/client";
import { listCategories, searchListings } from "@/server/marketplace/catalog";
import { MarketplaceClient } from "@/features/marketplace/MarketplaceClient";

export const generateMetadata = pageTitle("titles.marketplace");
export const dynamic = "force-dynamic";

export default async function MarketplacePage() {
  const ctx = await requireMerchant();
  const db = await getDb();
  const t = await getT();

  const [categories, listings] = await Promise.all([
    listCategories(db),
    searchListings(db, { limit: 50 }),
  ]);

  return (
    <>
      <Header title={t("marketplace.title")} backHref="/m" backLabel={t("common.back")} />
      <MarketplaceClient
        categories={categories}
        initialListings={listings}
        shopId={ctx.shop.id}
      />
    </>
  );
}
