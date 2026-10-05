import { z } from "zod";
import { route } from "@/server/api/handler";
import { updateSetting } from "@/server/admin/settings";

export const PUT = route({ auth: "admin", body: z.object({ value: z.union([z.string().max(80), z.number()]), reason: z.string() }).strict() }, ({ db, actor, params, body }) =>
  updateSetting(db, actor, params.key ?? "", body.value, body.reason),
);
