import { z } from "zod";
import { route } from "@/server/api/handler";
import { query } from "@/server/api/params";
import { checkout, listSales } from "@/server/commerce/sales";
import { schemas } from "@/lib/validation";

export const GET = route({ auth: "merchant" }, ({ db, merchant, req }) => {
  const q = query(req);
  const statuses = ["draft", "confirmed", "completed", "cancelled", "returned", "partially_returned"] as const;
  return listSales(db, merchant, { status: statuses.find((s) => s === q.status), accountId: q.accountId, before: q.before, limit: q.limit ? Number(q.limit) : undefined });
});

/** POS checkout. Prices come from the server; the financial services settle the cash and credit parts. */
export const POST = route({ auth: "merchant", body: schemas.sale.extend({ accountId: z.string().uuid().optional() }) }, ({ db, merchant, body }) => checkout(db, merchant, body));
