import { z } from "zod";
import { route } from "@/server/api/handler";
import { parkSale } from "@/server/commerce/sales";
import { schemas } from "@/lib/validation";

/** Park a cart (draft): no money, no stock. */
export const POST = route({ auth: "merchant", body: schemas.sale.omit({ tender: true }).extend({ accountId: z.string().uuid().optional() }) }, ({ db, merchant, body }) => parkSale(db, merchant, body));
