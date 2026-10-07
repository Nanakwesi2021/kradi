import { z } from "zod";
import { route } from "@/server/api/handler";
import { query } from "@/server/api/params";
import { adjustStock, stockList } from "@/server/commerce/inventory";
import { operationId } from "@/lib/validation";

export const GET = route({ auth: "merchant" }, ({ db, merchant, req }) => {
  const q = query(req);
  const filter = ["all", "low", "out", "over", "negative"].includes(q.filter ?? "") ? (q.filter as "all") : "all";
  return stockList(db, merchant, { locationId: q.locationId, filter, text: q.q, limit: q.limit ? Number(q.limit) : undefined });
});

/** Manual stock change (manager): adjustment, damage, loss or opening balance. Reason mandatory. */
export const POST = route(
  { auth: "merchant", body: z.object({ locationId: z.string().uuid().optional(), productId: z.string().uuid(), type: z.enum(["ADJUSTMENT", "DAMAGE", "LOSS", "OPENING_BALANCE"]), qtyMilli: z.number().int().min(-1_000_000_000).max(1_000_000_000).refine((v) => v !== 0), reason: z.string().trim().min(3).max(200), operationId, unitCostMinor: z.number().int().nonnegative().max(100_000_000).optional() }).strict() },
  ({ db, merchant, body }) => adjustStock(db, merchant, body),
);
