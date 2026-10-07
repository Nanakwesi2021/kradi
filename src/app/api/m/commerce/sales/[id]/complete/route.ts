import { z } from "zod";
import { route } from "@/server/api/handler";
import { idParam } from "@/server/api/params";
import { completeDraft } from "@/server/commerce/sales";

export const POST = route({ auth: "merchant", body: z.object({ cashMinor: z.number().int().nonnegative().max(1_000_000_000), creditMinor: z.number().int().nonnegative().max(1_000_000_000), cashSessionId: z.string().uuid().optional(), notify: z.boolean().optional(), overrideLimit: z.boolean().optional(), overrideReason: z.string().trim().min(3).max(200).optional() }).strict() }, ({ db, merchant, params, body }) => completeDraft(db, merchant, idParam(params), body));
