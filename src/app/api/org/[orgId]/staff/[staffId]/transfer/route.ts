import { z } from "zod";
import { route } from "@/server/api/handler";
import { AppError } from "@/server/errors";
import { orgContext } from "@/server/org/scope";
import { transferStaff } from "@/server/org/members";

export const POST = route({ auth: "user", body: z.object({ toShopId: z.string().uuid() }).strict() }, async ({ db, actor, params, body }) => {
  if (!params.staffId || !/^[0-9a-f-]{36}$/.test(params.staffId)) throw new AppError("NOT_FOUND");
  return transferStaff(db, await orgContext(db, actor, params.orgId), params.staffId, body.toShopId);
});
