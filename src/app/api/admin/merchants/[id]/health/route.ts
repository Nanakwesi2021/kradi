import { route } from "@/server/api/handler";
import { getMerchantHealth } from "@/server/admin/merchant-health";

export const GET = route(
  { auth: "admin", permission: "merchant.view" },
  async ({ db, actor, params }) => {
    const health = await getMerchantHealth(db, actor, params.id!);
    return health;
  },
);
