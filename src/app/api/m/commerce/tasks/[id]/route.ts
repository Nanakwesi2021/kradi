import { z } from "zod";
import { route } from "@/server/api/handler";
import { idParam } from "@/server/api/params";
import { resolveTask } from "@/server/commerce/automation";

export const PATCH = route({ auth: "merchant", body: z.object({ status: z.enum(["done", "dismissed"]) }).strict() }, ({ db, merchant, params, body }) => resolveTask(db, merchant, idParam(params), body.status));
