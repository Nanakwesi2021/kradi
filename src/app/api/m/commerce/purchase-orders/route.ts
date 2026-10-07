import { z } from "zod";
import { route } from "@/server/api/handler";
import { query } from "@/server/api/params";
import { createPurchaseOrder, listPurchaseOrders } from "@/server/commerce/procurement";

export const GET = route({ auth: "merchant" }, ({ db, merchant, req }) => {
  const s = query(req).status;
  const statuses = ["draft", "submitted", "approved", "ordered", "partially_received", "received", "cancelled"] as const;
  return listPurchaseOrders(db, merchant, { status: statuses.find((x) => x === s) });
});
export const POST = route(
  { auth: "merchant", body: z.object({ supplierId: z.string().uuid(), locationId: z.string().uuid().optional(), lines: z.array(z.object({ productId: z.string().uuid(), qtyMilli: z.number().int().positive().max(1_000_000_000), unitCostMinor: z.number().int().nonnegative().max(100_000_000) }).strict()).min(1).max(200), expectedAt: z.string().datetime({ offset: true }).optional() }).strict() },
  ({ db, merchant, body }) => createPurchaseOrder(db, merchant, body),
);
