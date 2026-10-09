import { and, desc, eq } from "drizzle-orm";
import { Header } from "@/components/ui/Header";
import { requireMerchant, pageTitle, getT } from "@/server/page";
import { getDb } from "@/server/db/client";
import { marketplaceQuotes, marketplaceProviders } from "@/server/db/schema";
import { MerchantQuotesClient } from "@/features/marketplace/MerchantQuotesClient";

export const generateMetadata = pageTitle("titles.marketplace_quotes");
export const dynamic = "force-dynamic";

export default async function MarketplaceQuotesPage() {
  const ctx = await requireMerchant();
  const db = await getDb();
  const t = await getT();

  const quotes = await db
    .select({
      id: marketplaceQuotes.id,
      reference: marketplaceQuotes.reference,
      status: marketplaceQuotes.status,
      version: marketplaceQuotes.version,
      subtotalMinor: marketplaceQuotes.subtotalMinor,
      shippingMinor: marketplaceQuotes.shippingMinor,
      totalMinor: marketplaceQuotes.totalMinor,
      validUntil: marketplaceQuotes.validUntil,
      requestNotes: marketplaceQuotes.requestNotes,
      providerNotes: marketplaceQuotes.providerNotes,
      createdAt: marketplaceQuotes.createdAt,
      providerName: marketplaceProviders.name,
    })
    .from(marketplaceQuotes)
    .innerJoin(marketplaceProviders, eq(marketplaceQuotes.providerId, marketplaceProviders.id))
    .where(eq(marketplaceQuotes.merchantId, ctx.shop.merchantId))
    .orderBy(desc(marketplaceQuotes.createdAt));

  return (
    <>
      <Header title={t("marketplace.myQuotes")} backHref="/m/marketplace" backLabel={t("marketplace.title")} />
      <MerchantQuotesClient initialQuotes={quotes} />
    </>
  );
}
