import { z } from "zod";
import { route } from "@/server/api/handler";
import { createTransfer, listTransfers } from "@/server/commerce/inventory";

export const GET = route({ auth: "merchant" }, ({ db, merchant }) => listTransfers(db, merchant));
export const POST = route(
  { auth: "merchant", body: z.object({ fromLocationId: z.string().uuid().optional(), toLocationId: z.string().uuid(), lines: z.array(z.object({ productId: z.string().uuid(), qtyMilli: z.number().int().positive().max(1_000_000_000) }).strict()).min(1).max(200), note: z.string().trim().max(200).optional() }).strict() },
  ({ db, merchant, body }) => createTransfer(db, merchant, body),
);
