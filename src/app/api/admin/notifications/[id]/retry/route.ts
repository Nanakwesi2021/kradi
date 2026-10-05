import { z } from "zod";
import { route } from "@/server/api/handler";
import { AppError } from "@/server/errors";
const id = (v?: string) => {
  if (!v || !/^[0-9a-f-]{36}$/.test(v)) throw new AppError("NOT_FOUND");
  return v;
};
const reasonBody = z.object({ reason: z.string() }).strict();
import { retryNotificationAsOperator } from "@/server/admin/ops";

/** Bounded, never for an opted-out recipient or an unconfigured channel; audited with the reason. */
export const POST = route({ auth: "admin", body: reasonBody }, ({ db, actor, params, body }) => retryNotificationAsOperator(db, actor, id(params.id), body.reason));
