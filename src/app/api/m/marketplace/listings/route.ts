import { z } from "zod";
import { route } from "@/server/api/handler";
import { createListing, searchListings } from "@/server/marketplace/catalog";

const createListingSchema = z
  .object({
    providerId: z.string().uuid(),
    categoryCode: z.string().min(1).max(64),
    title: z.string().trim().min(3).max(120),
    description: z.string().trim().max(2000).optional().nullable(),
    pricingModel: z.enum(["fixed", "quote_required", "tiered"]).default("fixed"),
    priceMinor: z.number().int().min(0).optional().nullable(),
    unit: z.string().trim().min(1).max(32).default("unit"),
    minOrderQtyMilli: z.number().int().min(100).default(1000),
    leadTimeDays: z.number().int().min(1).max(365).default(1),
    offers: z
      .array(
        z.object({
          title: z.string().trim().min(2).max(120),
          description: z.string().trim().max(500).optional().nullable(),
          fixedPriceMinor: z.number().int().min(0).optional(),
          discountBp: z.number().int().min(0).max(10000).optional(),
          minQuantityMilli: z.number().int().min(100).default(1000),
        })
      )
      .optional(),
  })
  .strict();

export const GET = route({ auth: "none" }, ({ db, req }) => {
  const url = new URL(req.url);
  const query = url.searchParams.get("q") ?? undefined;
  const categoryCode = url.searchParams.get("category") ?? undefined;
  const region = url.searchParams.get("region") ?? undefined;
  const pricingModel = (url.searchParams.get("pricingModel") as "fixed" | "quote_required" | "tiered") ?? undefined;
  const limit = url.searchParams.get("limit") ? Number(url.searchParams.get("limit")) : 30;
  const offset = url.searchParams.get("offset") ? Number(url.searchParams.get("offset")) : 0;

  return searchListings(db, { query, categoryCode, region, pricingModel, limit, offset });
});

export const POST = route(
  { auth: "merchant", body: createListingSchema },
  ({ db, merchant, body }) => createListing(db, merchant, body)
);
