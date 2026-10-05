import { z } from "zod";
import { route } from "@/server/api/handler";
import { AppError } from "@/server/errors";
const id = (v?: string) => {
  if (!v || !/^[0-9a-f-]{36}$/.test(v)) throw new AppError("NOT_FOUND");
  return v;
};
import { changeStaffStatus } from "@/server/admin/shops";

export const POST = route(
  { auth: "admin", body: z.object({ status: z.enum(["active", "suspended"]), reason: z.string(), confirm: z.boolean() }).strict() },
  ({ db, actor, params, body }) => changeStaffStatus(db, actor, id(params.id), body),
);
