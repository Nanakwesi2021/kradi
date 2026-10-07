import { z } from "zod";
import { route } from "@/server/api/handler";
import { idParam } from "@/server/api/params";
import { priceHistory, setPrice } from "@/server/commerce/catalog";

export const GET = route({ auth: "merchant" }, ({ db, merchant, params }) => priceHistory(db, merchant, idParam(params)));

export const POST = route(
  { auth: "merchant", body: z.object({ priceMinor: z.number().int().positive().max(100_000_000), scope: z.enum(["organization", "shop"]), kind: z.enum(["regular", "promo"]).optional(), effectiveFrom: z.string().datetime({ offset: true }).optional(), effectiveTo: z.string().datetime({ offset: true }).optional(), reason: z.string().trim().max(200).optional() }).strict() },
  ({ db, merchant, params, body }) => setPrice(db, merchant, idParam(params), body),
);
