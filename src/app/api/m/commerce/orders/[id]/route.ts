import { route } from "@/server/api/handler";
import { idParam } from "@/server/api/params";
import { orderDetail } from "@/server/commerce/orders";
import { requireFeature } from "@/server/commerce/config";
import { requirePermission } from "@/server/auth/context";

export const GET = route({ auth: "merchant" }, async ({ db, merchant, params }) => {
  await requireFeature(db, merchant, "orders");
  await requirePermission(db, merchant, "order.manage");
  return orderDetail(db, merchant.shop.id, idParam(params));
});
