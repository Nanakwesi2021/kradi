import { z } from "zod";
import { route } from "@/server/api/handler";
import { idParam } from "@/server/api/params";
import { updateSupplier } from "@/server/commerce/procurement";

export const PATCH = route(
  { auth: "merchant", body: z.object({ name: z.string().trim().min(1).max(120).optional(), reference: z.string().trim().max(60).nullable().optional(), contactName: z.string().trim().max(80).nullable().optional(), phone: z.string().trim().max(30).nullable().optional(), email: z.string().trim().email().max(120).nullable().optional(), leadTimeDays: z.number().int().min(0).max(365).nullable().optional() }).extend({ status: z.enum(["active", "archived"]).optional() }).strict() },
  ({ db, merchant, params, body }) => updateSupplier(db, merchant, idParam(params), body),
);
