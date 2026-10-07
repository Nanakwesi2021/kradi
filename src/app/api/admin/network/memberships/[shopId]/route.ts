import { z } from "zod";
import { route } from "@/server/api/handler";
import { adminSetMembership } from "@/server/network/directory";
import { uuid } from "@/lib/validation";
import { AppError } from "@/server/errors";

export const POST = route({ auth: "admin", permission: "network.manage", body: z.object({ status: z.enum(["active", "suspended"]), reason: z.string().trim().min(5).max(300), confirm: z.literal(true).optional() }).strict() }, ({ db, actor, params, body }) => {
  const id = uuid.safeParse(params.shopId);
  if (!id.success) throw new AppError("NOT_FOUND");
  return adminSetMembership(db, actor, id.data, body.status, body.reason);
});
