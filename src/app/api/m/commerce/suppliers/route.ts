import { z } from "zod";
import { route } from "@/server/api/handler";
import { query } from "@/server/api/params";
import { createSupplier, searchSuppliers } from "@/server/commerce/procurement";

export const GET = route({ auth: "merchant" }, ({ db, merchant, req }) => searchSuppliers(db, merchant, { text: query(req).q }));
export const POST = route({ auth: "merchant", body: z.object({ name: z.string().trim().min(1).max(120), reference: z.string().trim().max(60).nullable().optional(), contactName: z.string().trim().max(80).nullable().optional(), phone: z.string().trim().max(30).nullable().optional(), email: z.string().trim().email().max(120).nullable().optional(), leadTimeDays: z.number().int().min(0).max(365).nullable().optional() }).strict() }, ({ db, merchant, body }) => createSupplier(db, merchant, body));
