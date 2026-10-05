import { route } from "@/server/api/handler";
import { orgContext } from "@/server/org/scope";
import { createShop, createShopInput } from "@/server/org/shops";

export const POST = route({ auth: "user", body: createShopInput }, async ({ db, actor, params, body }) => createShop(db, await orgContext(db, actor, params.orgId), body));
