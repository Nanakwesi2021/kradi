import { z } from "zod";
import { route } from "@/server/api/handler";
import { idParam } from "@/server/api/params";
import { AppError } from "@/server/errors";
import { advanceOrder, fulfilOrder } from "@/server/commerce/orders";
import { operationId } from "@/lib/validation";

/** confirm | preparing | ready | cancel | fulfil */
export const POST = route(
  { auth: "merchant", body: z.object({ reason: z.string().trim().max(200).optional(), operationId: operationId.optional(), tender: z.object({ cashMinor: z.number().int().nonnegative().max(1_000_000_000), creditMinor: z.number().int().nonnegative().max(1_000_000_000), cashSessionId: z.string().uuid().optional(), notify: z.boolean().optional(), overrideLimit: z.boolean().optional(), overrideReason: z.string().trim().min(3).max(200).optional() }).strict().optional() }).strict() },
  ({ db, merchant, params, body }) => {
    const id = idParam(params);
    const map = { confirm: "confirmed", preparing: "preparing", ready: "ready", cancel: "cancelled" } as const;
    if (params.action === "fulfil") {
      if (!body.operationId || !body.tender) throw new AppError("VALIDATION", { fields: { tender: "required" } });
      return fulfilOrder(db, merchant, id, { operationId: body.operationId, tender: body.tender });
    }
    const to = map[params.action as keyof typeof map];
    if (!to) throw new AppError("NOT_FOUND");
    return advanceOrder(db, merchant, id, to, body.reason);
  },
);
