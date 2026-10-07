import { z } from "zod";
import { route } from "@/server/api/handler";
import { createCategory, listCategories } from "@/server/commerce/catalog";

export const GET = route({ auth: "merchant" }, ({ db, merchant }) => listCategories(db, merchant));
export const POST = route({ auth: "merchant", body: z.object({ name: z.string().trim().min(1).max(60) }).strict() }, ({ db, merchant, body }) => createCategory(db, merchant, body.name));
