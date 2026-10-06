import { z } from "zod";
import { route } from "@/server/api/handler";
import { reverseEntry } from "@/server/finance/journal";
import { uuid } from "@/lib/validation";
import { AppError } from "@/server/errors";

/** A journal correction is a reversal entry (never an edit). */
export const POST = route({ auth: "admin", permission: "finance.reconcile", body: z.object({ reason: z.string().trim().min(10).max(500) }).strict() }, ({ db, actor, params, body }) => {
  const id = uuid.safeParse(params.id);
  if (!id.success) throw new AppError("NOT_FOUND");
  return reverseEntry(db, actor, id.data, body.reason);
});
