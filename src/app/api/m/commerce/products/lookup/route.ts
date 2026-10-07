import { route } from "@/server/api/handler";
import { query } from "@/server/api/params";
import { lookupCode } from "@/server/commerce/catalog";

/** Barcode / SKU scanner lookup. */
export const GET = route({ auth: "merchant" }, ({ db, merchant, req }) => lookupCode(db, merchant, query(req).code ?? ""));
