import { route } from "@/server/api/handler";
import { shopDeliveries } from "@/server/webhooks/manage";

const STATUSES = ["pending", "delivered", "dead"] as const;

/** Owner: delivery history of this shop's webhooks (latest 100). */
export const GET = route({ auth: "merchant" }, ({ db, merchant, req }) => {
  const s = new URL(req.url).searchParams.get("status");
  return shopDeliveries(db, merchant, STATUSES.find((x) => x === s));
});
