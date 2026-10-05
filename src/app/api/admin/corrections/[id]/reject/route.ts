import { z } from "zod";
import { route } from "@/server/api/handler";
import { AppError } from "@/server/errors";
const id = (v?: string) => {
  if (!v || !/^[0-9a-f-]{36}$/.test(v)) throw new AppError("NOT_FOUND");
  return v;
};
const reasonBody = z.object({ reason: z.string() }).strict();
import { rejectCorrection } from "@/server/admin/transactions";

export const POST = route({ auth: "admin", body: reasonBody }, ({ db, actor, params, body }) => rejectCorrection(db, actor, id(params.id), body.reason));
