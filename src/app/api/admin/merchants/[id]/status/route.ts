import { z } from "zod";
import { route } from "@/server/api/handler";
import { AppError } from "@/server/errors";
const id = (v?: string) => {
  if (!v || !/^[0-9a-f-]{36}$/.test(v)) throw new AppError("NOT_FOUND");
  return v;
};
import { changeMerchantStatus, MERCHANT_STATUSES } from "@/server/admin/merchants";

/** Suspend, restrict, reactivate, deactivate… — permission, step-up, reason, confirmation, audit. */
export const POST = route(
  { auth: "admin", body: z.object({ status: z.enum(MERCHANT_STATUSES), reason: z.string(), confirm: z.boolean() }).strict() },
  ({ db, actor, params, body }) => changeMerchantStatus(db, actor, id(params.id), body),
);
