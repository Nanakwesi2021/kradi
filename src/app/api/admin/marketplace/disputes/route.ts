import { desc, eq } from "drizzle-orm";
import { route } from "@/server/api/handler";
import { marketplaceDisputes, marketplaceOrders, marketplaceProviders, type DisputeStatus } from "@/server/db/schema";

export const GET = route({ auth: "admin" }, async ({ db, req }) => {
  const url = new URL(req.url);
  const status = (url.searchParams.get("status") as DisputeStatus) ?? undefined;

  return await db
    .select({
      id: marketplaceDisputes.id,
      reference: marketplaceDisputes.reference,
      orderId: marketplaceDisputes.orderId,
      shopId: marketplaceDisputes.shopId,
      providerId: marketplaceDisputes.providerId,
      reason: marketplaceDisputes.reason,
      claimAmountMinor: marketplaceDisputes.claimAmountMinor,
      status: marketplaceDisputes.status,
      resolution: marketplaceDisputes.resolution,
      resolutionAction: marketplaceDisputes.resolutionAction,
      resolvedAmountMinor: marketplaceDisputes.resolvedAmountMinor,
      createdAt: marketplaceDisputes.createdAt,
      orderNumber: marketplaceOrders.orderNumber,
      providerName: marketplaceProviders.name,
    })
    .from(marketplaceDisputes)
    .innerJoin(marketplaceOrders, eq(marketplaceDisputes.orderId, marketplaceOrders.id))
    .innerJoin(marketplaceProviders, eq(marketplaceDisputes.providerId, marketplaceProviders.id))
    .where(status ? eq(marketplaceDisputes.status, status) : undefined)
    .orderBy(desc(marketplaceDisputes.createdAt))
    .limit(50);
});
