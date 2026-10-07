import { z } from "zod";
import { route } from "@/server/api/handler";
import { idParam, query } from "@/server/api/params";
import { addTag, removeTag } from "@/server/commerce/crm";

export const POST = route({ auth: "merchant", body: z.object({ tag: z.string().trim().min(1).max(24) }).strict() }, ({ db, merchant, params, body }) => addTag(db, merchant, idParam(params), body.tag));
export const DELETE = route({ auth: "merchant" }, ({ db, merchant, params, req }) => removeTag(db, merchant, idParam(params), query(req).tag ?? ""));
