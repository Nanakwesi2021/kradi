import "server-only";
import { and, desc, eq, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import {
  marketplaceListings,
  marketplaceOffers,
  marketplaceOrders,
  marketplaceOrderLines,
  marketplaceProviders,
  marketplaceQuotes,
  marketplaceQuoteLines,
  type MarketplaceOrderStatus,
} from "../db/schema";
import { AppError } from "../errors";
import { newReference } from "../secret";
import type { MerchantContext } from "../auth/context";
import { calculateAndRecordCommission } from "./commission";

export const ORDER_TRANSITIONS: Record<
  MarketplaceOrderStatus,
  readonly MarketplaceOrderStatus[]
> = {
  draft: ["submitted", "cancelled"],
  submitted: ["confirmed", "cancelled"],
  confirmed: ["processing", "cancelled", "disputed"],
  processing: ["fulfilling", "cancelled", "disputed"],
  fulfilling: ["completed", "disputed"],
  completed: ["cancelled", "disputed"],
  cancelled: [],
  disputed: ["completed", "cancelled"],
};

export interface CreateOrderFromQuoteInput {
  quoteId: string;
  clientOperationId: string;
  deliveryNotes?: string | null;
  shippingAddress?: {
    address?: string;
    area?: string;
    city?: string;
    phone?: string;
    recipientName?: string;
  };
}

export async function createOrderFromQuote(
  db: Db,
  ctx: MerchantContext,
  input: CreateOrderFromQuoteInput
) {
  const [quote] = await db
    .select()
    .from(marketplaceQuotes)
    .where(
      and(
        eq(marketplaceQuotes.id, input.quoteId),
        eq(marketplaceQuotes.merchantId, ctx.shop.merchantId)
      )
    )
    .limit(1);

  if (!quote) {
    throw new AppError("NOT_FOUND", { reason: "Quote not found for this merchant" });
  }

  if (quote.status !== "accepted") {
    throw new AppError("INVALID_STATE", { reason: "Order can only be created from an accepted quote" });
  }

  const [provider] = await db
    .select()
    .from(marketplaceProviders)
    .where(eq(marketplaceProviders.id, quote.providerId))
    .limit(1);

  if (!provider) {
    throw new AppError("NOT_FOUND", { reason: "Marketplace provider not found" });
  }

  // Idempotency check on (shopId, clientOperationId)
  const [existing] = await db
    .select()
    .from(marketplaceOrders)
    .where(
      and(
        eq(marketplaceOrders.shopId, quote.shopId),
        eq(marketplaceOrders.clientOperationId, input.clientOperationId)
      )
    )
    .limit(1);

  if (existing) {
    return existing;
  }

  const orderNumber = newReference("MP-ORD");

  return await db.transaction(async (tx) => {
    const [order] = await tx
      .insert(marketplaceOrders)
      .values({
        orderNumber,
        merchantId: ctx.shop.merchantId,
        shopId: quote.shopId,
        providerId: provider.id,
        quoteId: quote.id,
        clientOperationId: input.clientOperationId,
        status: "submitted",
        paymentStatus: "pending",
        fulfillmentStatus: "unfulfilled",
        subtotalMinor: quote.subtotalMinor,
        taxMinor: quote.taxMinor,
        shippingMinor: quote.shippingMinor,
        totalMinor: quote.totalMinor,
        currency: quote.currency,
        shippingAddress: input.shippingAddress ?? null,
        deliveryNotes: input.deliveryNotes ?? quote.requestNotes,
        createdBy: ctx.userId,
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      .returning();

    if (!order) {
      throw new AppError("INTERNAL", { reason: "Failed to create marketplace order" });
    }

    const qLines = await tx
      .select()
      .from(marketplaceQuoteLines)
      .where(eq(marketplaceQuoteLines.quoteId, quote.id));

    for (const ql of qLines) {
      await tx.insert(marketplaceOrderLines).values({
        orderId: order.id,
        listingId: ql.listingId,
        description: ql.description,
        unit: ql.unit,
        qtyMilli: ql.qtyMilli,
        unitPriceMinor: ql.unitPriceMinor,
        lineTotalMinor: ql.lineTotalMinor,
      });
    }

    return order;
  });
}

export interface CreateDirectOrderInput {
  providerId: string;
  listingId: string;
  offerId?: string | null;
  shopId: string;
  qtyMilli: number;
  clientOperationId: string;
  shippingAddress?: {
    address?: string;
    area?: string;
    city?: string;
    phone?: string;
    recipientName?: string;
  };
  deliveryNotes?: string | null;
}

export async function createDirectOrder(
  db: Db,
  ctx: MerchantContext,
  input: CreateDirectOrderInput
) {
  if (input.qtyMilli <= 0) {
    throw new AppError("VALIDATION", { reason: "Quantity must be greater than zero" });
  }

  const [provider] = await db
    .select()
    .from(marketplaceProviders)
    .where(eq(marketplaceProviders.id, input.providerId))
    .limit(1);

  if (!provider || (provider.status !== "verified" && provider.status !== "active")) {
    throw new AppError("INVALID_STATE", { reason: "Provider is not currently active on the marketplace" });
  }

  const [listing] = await db
    .select()
    .from(marketplaceListings)
    .where(eq(marketplaceListings.id, input.listingId))
    .limit(1);

  if (!listing || listing.status !== "published") {
    throw new AppError("INVALID_STATE", { reason: "Listing is not available" });
  }

  let unitPrice = listing.priceMinor ?? 0;
  if (input.offerId) {
    const [offer] = await db
      .select()
      .from(marketplaceOffers)
      .where(eq(marketplaceOffers.id, input.offerId))
      .limit(1);
    if (offer && offer.fixedPriceMinor) {
      unitPrice = offer.fixedPriceMinor;
    }
  }

  if (unitPrice <= 0 && listing.pricingModel !== "quote_required") {
    throw new AppError("VALIDATION", { reason: "Item requires quote request" });
  }

  // Idempotency check
  const [existing] = await db
    .select()
    .from(marketplaceOrders)
    .where(
      and(
        eq(marketplaceOrders.shopId, input.shopId),
        eq(marketplaceOrders.clientOperationId, input.clientOperationId)
      )
    )
    .limit(1);

  if (existing) {
    return existing;
  }

  // qty is in milli (1000 = 1 unit)
  const subtotal = Math.round((unitPrice * input.qtyMilli) / 1000);
  const total = subtotal;
  const orderNumber = newReference("MP-ORD");

  return await db.transaction(async (tx) => {
    const [order] = await tx
      .insert(marketplaceOrders)
      .values({
        orderNumber,
        merchantId: ctx.shop.merchantId,
        shopId: input.shopId,
        providerId: provider.id,
        clientOperationId: input.clientOperationId,
        status: "submitted",
        paymentStatus: "pending",
        fulfillmentStatus: "unfulfilled",
        subtotalMinor: subtotal,
        shippingMinor: 0,
        taxMinor: 0,
        totalMinor: total,
        currency: listing.currency,
        shippingAddress: input.shippingAddress ?? null,
        deliveryNotes: input.deliveryNotes ?? null,
        createdBy: ctx.userId,
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      .returning();

    if (!order) {
      throw new AppError("INTERNAL", { reason: "Failed to create direct order" });
    }

    await tx.insert(marketplaceOrderLines).values({
      orderId: order.id,
      listingId: listing.id,
      description: listing.title,
      unit: listing.unit,
      qtyMilli: input.qtyMilli,
      unitPriceMinor: unitPrice,
      lineTotalMinor: subtotal,
    });

    return order;
  });
}

export async function transitionOrderStatus(
  db: Db,
  orderId: string,
  userMerchantId: string,
  toStatus: MarketplaceOrderStatus,
  reason?: string
) {
  const [order] = await db
    .select()
    .from(marketplaceOrders)
    .where(eq(marketplaceOrders.id, orderId))
    .limit(1);

  if (!order) {
    throw new AppError("NOT_FOUND", { reason: "Marketplace order not found" });
  }

  const [provider] = await db
    .select()
    .from(marketplaceProviders)
    .where(eq(marketplaceProviders.id, order.providerId))
    .limit(1);

  const isMerchant = order.merchantId === userMerchantId;
  const isProvider = provider && provider.merchantId === userMerchantId;

  if (!isMerchant && !isProvider) {
    throw new AppError("FORBIDDEN", { reason: "Not authorized to transition this order" });
  }

  const allowed = ORDER_TRANSITIONS[order.status];
  if (!allowed.includes(toStatus)) {
    throw new AppError("INVALID_STATE", {
      reason: `Cannot transition order from ${order.status} to ${toStatus}. Allowed: ${allowed.join(", ")}`,
    });
  }

  const now = new Date();
  const updateData: Partial<typeof marketplaceOrders.$inferInsert> = {
    status: toStatus,
    updatedAt: now,
  };

  if (toStatus === "completed") {
    updateData.completedAt = now;
    updateData.fulfillmentStatus = "delivered";
  } else if (toStatus === "cancelled") {
    updateData.cancelledAt = now;
    updateData.cancellationReason = reason ?? "Cancelled by participant";
  }

  const [updated] = await db
    .update(marketplaceOrders)
    .set(updateData)
    .where(eq(marketplaceOrders.id, order.id))
    .returning();

  // If order completed, update provider order count and record commission
  if (toStatus === "completed" && updated) {
    await db
      .update(marketplaceProviders)
      .set({
        orderCount: sql`${marketplaceProviders.orderCount} + 1`,
        updatedAt: now,
      })
      .where(eq(marketplaceProviders.id, order.providerId));

    await calculateAndRecordCommission(db, updated.id);
  }

  return updated;
}

export async function attachPaymentToOrder(
  db: Db,
  orderId: string,
  paymentId: string,
  paymentStatus: "pending" | "authorized" | "captured" | "refunded" | "failed"
) {
  const [updated] = await db
    .update(marketplaceOrders)
    .set({
      paymentId,
      paymentStatus,
      updatedAt: new Date(),
    })
    .where(eq(marketplaceOrders.id, orderId))
    .returning();

  return updated;
}

export async function getOrderDetail(
  db: Db,
  orderId: string,
  userMerchantId: string
) {
  const [order] = await db
    .select()
    .from(marketplaceOrders)
    .where(eq(marketplaceOrders.id, orderId))
    .limit(1);

  if (!order) {
    throw new AppError("NOT_FOUND", { reason: "Marketplace order not found" });
  }

  const [provider] = await db
    .select()
    .from(marketplaceProviders)
    .where(eq(marketplaceProviders.id, order.providerId))
    .limit(1);

  if (order.merchantId !== userMerchantId && (!provider || provider.merchantId !== userMerchantId)) {
    throw new AppError("FORBIDDEN", { reason: "Access denied to this order" });
  }

  const lines = await db
    .select()
    .from(marketplaceOrderLines)
    .where(eq(marketplaceOrderLines.orderId, order.id));

  return { ...order, lines, provider };
}
