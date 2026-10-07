import { z } from "zod";
import { route } from "@/server/api/handler";
import { requestQuote } from "@/server/marketplace/quotes";

const requestQuoteSchema = z
  .object({
    providerId: z.string().uuid(),
    listingId: z.string().uuid().optional().nullable(),
    requestNotes: z.string().trim().max(1000).optional().nullable(),
    lines: z
      .array(
        z.object({
          listingId: z.string().uuid().optional().nullable(),
          description: z.string().trim().min(2).max(200),
          qtyMilli: z.number().int().min(1),
          unit: z.string().trim().min(1).max(32).default("unit"),
        })
      )
      .min(1),
  })
  .strict();

export const POST = route(
  { auth: "merchant", body: requestQuoteSchema },
  ({ db, merchant, body }) => {
    return requestQuote(db, merchant, {
      ...body,
      shopId: merchant.shop.id,
    });
  }
);
