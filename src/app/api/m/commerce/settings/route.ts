import { z } from "zod";
import { route } from "@/server/api/handler";
import { COMMERCE_SETTING_KEYS, commerceSetting, setCommerceSetting } from "@/server/commerce/config";
import { requirePermission } from "@/server/auth/context";

export const GET = route({ auth: "merchant" }, async ({ db, merchant }) => {
  await requirePermission(db, merchant, "reports.read");
  return Object.fromEntries(await Promise.all(COMMERCE_SETTING_KEYS.map(async (k) => [k, await commerceSetting(db, merchant.shop.merchantId, merchant.shop.id, k)])));
});

export const PUT = route(
  { auth: "merchant", body: z.object({ key: z.enum(COMMERCE_SETTING_KEYS as unknown as [string, ...string[]]), value: z.number().int().nonnegative(), scope: z.enum(["organization", "shop"]) }).strict() },
  ({ db, merchant, body }) => setCommerceSetting(db, merchant, body as never),
);
