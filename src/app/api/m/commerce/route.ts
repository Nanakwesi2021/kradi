import { z } from "zod";
import { route } from "@/server/api/handler";
import { commerceState, setFeature, COMMERCE_FEATURES } from "@/server/commerce/config";
import { requirePermission } from "@/server/auth/context";

/** Which commerce features exist for this shop: platform flag, plan entitlement, activation, usable. */
export const GET = route({ auth: "merchant" }, async ({ db, merchant }) => {
  await requirePermission(db, merchant, "customer.read");
  return { features: await commerceState(db, merchant.shop.merchantId, merchant.shop.id) };
});

/** Owner: activate or deactivate a feature (explicit, reversible, audited; data is kept). */
export const PUT = route(
  { auth: "merchant", body: z.object({ feature: z.enum(COMMERCE_FEATURES as unknown as [string, ...string[]]), status: z.enum(["active", "inactive"]) }).strict() },
  async ({ db, merchant, body }) => ({ features: await setFeature(db, merchant, body.feature as never, body.status) }),
);
