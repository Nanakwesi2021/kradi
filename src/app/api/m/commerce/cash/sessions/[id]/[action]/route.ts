import { z } from "zod";
import { route } from "@/server/api/handler";
import { idParam } from "@/server/api/params";
import { AppError } from "@/server/errors";
import { closeSession, drawerMovement, reviewSession } from "@/server/commerce/cash";
import { operationId } from "@/lib/validation";

/** movement (add/remove cash) | close (with the physical count) | review (manager, large variance) */
export const POST = route(
  { auth: "merchant", body: z.object({ type: z.enum(["add", "remove"]).optional(), amountMinor: z.number().int().positive().max(100_000_000).optional(), reason: z.string().trim().max(200).optional(), operationId: operationId.optional(), countedMinor: z.number().int().nonnegative().max(1_000_000_000).optional(), note: z.string().trim().max(300).optional() }).strict() },
  ({ db, merchant, params, body }) => {
    const id = idParam(params);
    if (params.action === "movement" && body.type && body.amountMinor && body.operationId) return drawerMovement(db, merchant, { sessionId: id, type: body.type, amountMinor: body.amountMinor, reason: body.reason ?? "", operationId: body.operationId });
    if (params.action === "close" && body.countedMinor !== undefined) return closeSession(db, merchant, id, { countedMinor: body.countedMinor });
    if (params.action === "review") return reviewSession(db, merchant, id, body.note ?? "");
    throw new AppError(params.action === "movement" || params.action === "close" ? "VALIDATION" : "NOT_FOUND");
  },
);
