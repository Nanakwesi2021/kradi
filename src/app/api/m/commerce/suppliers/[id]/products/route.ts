import { z } from "zod";
import { route } from "@/server/api/handler";
import { idParam } from "@/server/api/params";
import { setSupplierProduct } from "@/server/commerce/procurement";

export const POST = route(
  { auth: "merchant", body: z.object({ productId: z.string().uuid(), supplierSku: z.string().trim().max(60).nullable().optional(), costMinor: z.number().int().nonnegative().max(100_000_000).nullable().optional() }).strict() },
  ({ db, merchant, params, body }) => setSupplierProduct(db, merchant, idParam(params), body),
);
