import { z } from "zod";
import { route } from "@/server/api/handler";
import { query } from "@/server/api/params";
import { createOrder, listOrders } from "@/server/commerce/orders";
import { operationId } from "@/lib/validation";

export const GET = route({ auth: "merchant" }, ({ db, merchant, req }) => {
  const s = query(req).status;
  const statuses = ["draft", "placed", "confirmed", "preparing", "ready", "fulfilled", "cancelled", "returned"] as const;
  return listOrders(db, merchant, { status: statuses.find((x) => x === s) });
});
export const POST = route(
  { auth: "merchant", body: z.object({ operationId, channel: z.enum(["in_store", "online", "qr", "partner", "delivery"]), accountId: z.string().uuid().optional(), lines: z.array(z.object({ productId: z.string().uuid(), qtyMilli: z.number().int().positive().max(1_000_000_000) }).strict()).min(1).max(100), note: z.string().trim().max(200).optional() }).strict() },
  ({ db, merchant, body }) => createOrder(db, merchant, body),
);
