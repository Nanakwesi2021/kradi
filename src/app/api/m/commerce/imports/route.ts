import { z } from "zod";
import { route } from "@/server/api/handler";
import { createImport } from "@/server/commerce/imports";

/** Upload a CSV: validated and previewed; nothing is applied until the owner approves. */
export const POST = route({ auth: "merchant", body: z.object({ kind: z.enum(["products", "suppliers", "opening_stock"]), csv: z.string().min(1).max(2_000_000) }).strict() }, ({ db, merchant, body }) => createImport(db, merchant, body));
