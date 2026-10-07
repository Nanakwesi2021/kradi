import { z } from "zod";
import { route } from "@/server/api/handler";
import { idParam } from "@/server/api/params";
import { countDetail, recordCountLine } from "@/server/commerce/inventory";

export const GET = route({ auth: "merchant" }, ({ db, merchant, params }) => countDetail(db, merchant, idParam(params)));
export const POST = route(
  { auth: "merchant", body: z.object({ productId: z.string().uuid(), countedMilli: z.number().int().nonnegative().max(1_000_000_000), reason: z.string().trim().max(200).optional() }).strict() },
  ({ db, merchant, params, body }) => recordCountLine(db, merchant, idParam(params), body),
);
