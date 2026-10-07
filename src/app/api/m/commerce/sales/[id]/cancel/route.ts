import { z } from "zod";
import { route } from "@/server/api/handler";
import { idParam } from "@/server/api/params";
import { cancelSale } from "@/server/commerce/sales";

export const POST = route({ auth: "merchant", body: z.object({ reason: z.string().trim().min(3).max(200) }).strict() }, ({ db, merchant, params, body }) => cancelSale(db, merchant, idParam(params), body.reason));
