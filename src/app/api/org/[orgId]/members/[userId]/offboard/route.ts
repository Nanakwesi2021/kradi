import { z } from "zod";
import { route } from "@/server/api/handler";
import { AppError } from "@/server/errors";
import { orgContext } from "@/server/org/scope";
import { offboard } from "@/server/org/members";

export const POST = route({ auth: "user", body: z.object({ scope: z.enum(["shop", "organization"]), shopId: z.string().uuid().optional() }).strict() }, async ({ db, actor, params, body }) => {
  if (!params.userId || !/^[0-9a-f-]{36}$/.test(params.userId)) throw new AppError("NOT_FOUND");
  return offboard(db, await orgContext(db, actor, params.orgId), params.userId, body);
});
