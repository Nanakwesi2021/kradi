import { route } from "@/server/api/handler";
import { myShops } from "@/server/org/shops";

/** Shops the signed-in person can operate (shop switcher). Only their own active memberships. */
export const GET = route({ auth: "user" }, async ({ db, actor }) => {
  const shops = await myShops(db, actor);
  return { activeShopId: actor.activeShopId ?? null, shops: shops.map((s) => ({ shopId: s.shopId, name: s.name, role: s.role, organization: s.organization })) };
});
