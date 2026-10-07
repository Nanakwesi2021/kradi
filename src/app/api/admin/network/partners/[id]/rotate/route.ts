import { z } from "zod";
import { route } from "@/server/api/handler";
import { rotatePartnerSecret } from "@/server/network/partners";
import { uuid } from "@/lib/validation";
import { AppError } from "@/server/errors";

export const POST = route({ auth: "admin", permission: "network.manage", body: z.object({ confirm: z.literal(true).optional() }).strict() }, ({ db, actor, params }) => {
  const id = uuid.safeParse(params.id);
  if (!id.success) throw new AppError("NOT_FOUND");
  return rotatePartnerSecret(db, actor, id.data);
});
