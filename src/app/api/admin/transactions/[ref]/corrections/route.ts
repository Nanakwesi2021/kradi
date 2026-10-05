import { z } from "zod";
import { route } from "@/server/api/handler";
import { AppError } from "@/server/errors";
import { requestCorrection } from "@/server/admin/transactions";

/** Request a correction (compensating ledger entry after a second person approves). Never an edit. */
export const POST = route(
  {
    auth: "admin",
    body: z.object({ kind: z.enum(["wrong_amount", "wrong_customer", "duplicate", "other"]), replacementAmountMinor: z.number().int().positive().max(10_000_000_000).optional(), reason: z.string() }).strict(),
  },
  ({ db, actor, params, body }) => {
    if (!/^[0-9a-f-]{36}$/.test(params.ref ?? "")) throw new AppError("NOT_FOUND");
    return requestCorrection(db, actor, params.ref!, body);
  },
);
