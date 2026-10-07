import { z } from "zod";
import { route } from "@/server/api/handler";
import { idParam } from "@/server/api/params";
import { decideImport, getImport } from "@/server/commerce/imports";

export const GET = route({ auth: "merchant" }, ({ db, merchant, params }) => getImport(db, merchant, idParam(params)));
export const POST = route({ auth: "merchant", body: z.object({ decision: z.enum(["approved", "cancelled"]) }).strict() }, ({ db, merchant, params, body }) => decideImport(db, merchant, idParam(params), body.decision));
