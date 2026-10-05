import { z } from "zod";
import { route } from "@/server/api/handler";
import { AppError } from "@/server/errors";
const id = (v?: string) => {
  if (!v || !/^[0-9a-f-]{36}$/.test(v)) throw new AppError("NOT_FOUND");
  return v;
};
import { approveCorrection } from "@/server/admin/transactions";

/** Second person: posts the reversal through the ledger (source admin_correction). */
export const POST = route({ auth: "admin", body: z.object({ note: z.string().max(500).optional() }).strict() }, ({ db, actor, params, body }) => approveCorrection(db, actor, id(params.id), body.note));
