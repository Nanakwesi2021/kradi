import { z } from "zod";
import { route } from "@/server/api/handler";
import { idParam } from "@/server/api/params";
import { returnSale } from "@/server/commerce/sales";
import { operationId } from "@/lib/validation";

export const POST = route(
  { auth: "merchant", body: z.object({ operationId, lines: z.array(z.object({ saleLineId: z.string().uuid(), qtyMilli: z.number().int().positive().max(1_000_000_000) }).strict()).min(1).max(100), reason: z.enum(["damaged", "wrong_item", "customer_changed_mind", "expired", "other"]), restock: z.boolean(), cashSessionId: z.string().uuid().optional() }).strict() },
  ({ db, merchant, params, body }) => returnSale(db, merchant, idParam(params), body),
);
