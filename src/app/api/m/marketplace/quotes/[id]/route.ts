import { z } from "zod";
import { route } from "@/server/api/handler";
import { acceptQuote, getQuoteDetail, provideQuote } from "@/server/marketplace/quotes";

const patchQuoteSchema = z
  .object({
    action: z.enum(["accept", "provide"]),
    validUntil: z.string().datetime().optional(),
    shippingMinor: z.number().int().min(0).optional(),
    taxMinor: z.number().int().min(0).optional(),
    providerNotes: z.string().trim().max(1000).optional().nullable(),
    lines: z
      .array(
        z.object({
          id: z.string().uuid(),
          unitPriceMinor: z.number().int().min(0),
        })
      )
      .optional(),
  })
  .strict();

export const GET = route({ auth: "merchant" }, ({ db, merchant, params }) => {
  return getQuoteDetail(db, params.id!, merchant.shop.merchantId);
});

export const PATCH = route(
  { auth: "merchant", body: patchQuoteSchema },
  async ({ db, merchant, params, body }) => {
    if (body.action === "accept") {
      return acceptQuote(db, merchant, params.id!);
    }

    if (body.action === "provide") {
      if (!body.validUntil || !body.lines) {
        throw new Error("validUntil and lines are required to provide a quote");
      }
      return provideQuote(db, {
        quoteId: params.id!,
        providerMerchantId: merchant.shop.merchantId,
        validUntil: new Date(body.validUntil),
        shippingMinor: body.shippingMinor,
        taxMinor: body.taxMinor,
        providerNotes: body.providerNotes,
        lines: body.lines,
      });
    }
  }
);
