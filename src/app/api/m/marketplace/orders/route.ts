import { z } from "zod";
import { route } from "@/server/api/handler";
import { createDirectOrder, createOrderFromQuote } from "@/server/marketplace/orders";

const createOrderSchema = z
  .object({
    quoteId: z.string().uuid().optional(),
    providerId: z.string().uuid().optional(),
    listingId: z.string().uuid().optional(),
    offerId: z.string().uuid().optional().nullable(),
    qtyMilli: z.number().int().min(1).optional(),
    clientOperationId: z.string().trim().min(8).max(64),
    deliveryNotes: z.string().trim().max(1000).optional().nullable(),
    shippingAddress: z
      .object({
        address: z.string().trim().max(200).optional(),
        area: z.string().trim().max(100).optional(),
        city: z.string().trim().max(100).optional(),
        phone: z.string().trim().max(20).optional(),
        recipientName: z.string().trim().max(100).optional(),
      })
      .optional(),
  })
  .strict();

export const POST = route(
  { auth: "merchant", body: createOrderSchema },
  async ({ db, merchant, body }) => {
    if (body.quoteId) {
      return createOrderFromQuote(db, merchant, {
        quoteId: body.quoteId,
        clientOperationId: body.clientOperationId,
        deliveryNotes: body.deliveryNotes,
        shippingAddress: body.shippingAddress,
      });
    }

    if (!body.providerId || !body.listingId || !body.qtyMilli) {
      throw new Error("Direct order requires providerId, listingId, and qtyMilli");
    }

    return createDirectOrder(db, merchant, {
      providerId: body.providerId,
      listingId: body.listingId,
      offerId: body.offerId,
      shopId: merchant.shop.id,
      qtyMilli: body.qtyMilli,
      clientOperationId: body.clientOperationId,
      deliveryNotes: body.deliveryNotes,
      shippingAddress: body.shippingAddress,
    });
  }
);
