import { desc, eq } from "drizzle-orm";
import { Header } from "@/components/ui/Header";
import { requireMerchant, pageTitle, getT } from "@/server/page";
import { getDb } from "@/server/db/client";
import { marketplaceOrders, marketplaceProviders, marketplaceReviews } from "@/server/db/schema";
import { MerchantOrdersClient } from "@/features/marketplace/MerchantOrdersClient";

export const generateMetadata = pageTitle("titles.marketplace_orders");
export const dynamic = "force-dynamic";

export default async function MarketplaceOrdersPage() {
  const ctx = await requireMerchant();
  const db = await getDb();
  const t = await getT();

  const orders = await db
    .select({
      id: marketplaceOrders.id,
      orderNumber: marketplaceOrders.orderNumber,
      status: marketplaceOrders.status,
      paymentStatus: marketplaceOrders.paymentStatus,
      fulfillmentStatus: marketplaceOrders.fulfillmentStatus,
      totalMinor: marketplaceOrders.totalMinor,
      currency: marketplaceOrders.currency,
      deliveryNotes: marketplaceOrders.deliveryNotes,
      createdAt: marketplaceOrders.createdAt,
      providerId: marketplaceProviders.id,
      providerName: marketplaceProviders.name,
      hasReview: marketplaceReviews.id,
    })
    .from(marketplaceOrders)
    .innerJoin(marketplaceProviders, eq(marketplaceOrders.providerId, marketplaceProviders.id))
    .leftJoin(marketplaceReviews, eq(marketplaceReviews.orderId, marketplaceOrders.id))
    .where(eq(marketplaceOrders.merchantId, ctx.shop.merchantId))
    .orderBy(desc(marketplaceOrders.createdAt));

  return (
    <>
      <Header title={t("marketplace.myOrders")} backHref="/m/marketplace" backLabel={t("marketplace.title")} />
      <MerchantOrdersClient initialOrders={orders.map((o) => ({ ...o, hasReview: Boolean(o.hasReview) }))} />
    </>
  );
}
