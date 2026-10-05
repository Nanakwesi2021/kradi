import { z } from "zod";
import { route } from "@/server/api/handler";
import { AppError } from "@/server/errors";
import { orgContext } from "@/server/org/scope";
import { assignShopRegion } from "@/server/org/shops";

export const PATCH = route({ auth: "user", body: z.object({ regionId: z.string().uuid().nullable() }).strict() }, async ({ db, actor, params, body }) => {
  if (!params.shopId || !/^[0-9a-f-]{36}$/.test(params.shopId)) throw new AppError("NOT_FOUND");
  return assignShopRegion(db, await orgContext(db, actor, params.orgId), params.shopId, body.regionId);
});
