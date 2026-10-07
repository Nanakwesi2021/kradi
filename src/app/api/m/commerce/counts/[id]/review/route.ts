import { z } from "zod";
import { route } from "@/server/api/handler";
import { idParam } from "@/server/api/params";
import { reviewCount } from "@/server/commerce/inventory";

export const POST = route(
  { auth: "merchant", body: z.object({ decision: z.enum(["approved", "rejected"]), reason: z.string().trim().min(3).max(200) }).strict() },
  ({ db, merchant, params, body }) => reviewCount(db, merchant, idParam(params), body),
);
