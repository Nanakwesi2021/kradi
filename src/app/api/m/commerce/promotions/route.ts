import { z } from "zod";
import { route } from "@/server/api/handler";
import { activePromotions, createPromotion, requireCatalog } from "@/server/commerce/catalog";
import { requirePermission } from "@/server/auth/context";

export const GET = route({ auth: "merchant" }, async ({ db, merchant }) => {
  await requireCatalog(db, merchant);
  await requirePermission(db, merchant, "catalog.read");
  return activePromotions(db, merchant);
});

export const POST = route(
  { auth: "merchant", body: z.object({ name: z.string().trim().min(1).max(80), kind: z.enum(["percent_cart", "amount_cart", "percent_product"]), percentBp: z.number().int().min(1).max(9000).optional(), amountMinor: z.number().int().positive().max(100_000_000).optional(), productIds: z.array(z.string().uuid()).max(200).optional(), minSubtotalMinor: z.number().int().nonnegative().max(1_000_000_000).optional(), startsAt: z.string().datetime({ offset: true }), endsAt: z.string().datetime({ offset: true }), usageLimit: z.number().int().positive().max(1_000_000).nullable().optional(), scope: z.enum(["organization", "shop"]) }).strict() },
  ({ db, merchant, body }) => createPromotion(db, merchant, body),
);
