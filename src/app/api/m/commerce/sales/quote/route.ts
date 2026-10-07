import { z } from "zod";
import { route } from "@/server/api/handler";
import { quoteCart } from "@/server/commerce/sales";
import { schemas } from "@/lib/validation";

/** Server totals for a cart (nothing is written). */
export const POST = route({ auth: "merchant", body: schemas.sale.omit({ tender: true, operationId: true }).extend({ accountId: z.string().uuid().optional() }) }, ({ db, merchant, body }) => quoteCart(db, merchant, body));
