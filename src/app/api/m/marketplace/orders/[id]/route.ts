import { z } from "zod";
import { route } from "@/server/api/handler";
import { getOrderDetail, transitionOrderStatus } from "@/server/marketplace/orders";
import { MARKETPLACE_ORDER_STATUSES } from "@/server/db/schema";

const patchOrderSchema = z
  .object({
    status: z.enum(MARKETPLACE_ORDER_STATUSES),
    reason: z.string().trim().max(500).optional(),
  })
  .strict();

export const GET = route({ auth: "merchant" }, ({ db, merchant, params }) => {
  return getOrderDetail(db, params.id!, merchant.shop.merchantId);
});

export const PATCH = route(
  { auth: "merchant", body: patchOrderSchema },
  ({ db, merchant, params, body }) => {
    return transitionOrderStatus(
      db,
      params.id!,
      merchant.shop.merchantId,
      body.status,
      body.reason
    );
  }
);
