import { z } from "zod";
import { route } from "@/server/api/handler";
import { idParam } from "@/server/api/params";
import { AppError } from "@/server/errors";
import { cancelTransfer, receiveTransfer, sendTransfer } from "@/server/commerce/inventory";

/** send | receive | cancel */
export const POST = route(
  { auth: "merchant", body: z.object({ lines: z.array(z.object({ productId: z.string().uuid(), qtyMilli: z.number().int().nonnegative().max(1_000_000_000) }).strict()).max(200).optional() }).strict() },
  ({ db, merchant, params, body }) => {
    const id = idParam(params);
    if (params.action === "send") return sendTransfer(db, merchant, id);
    if (params.action === "receive") return receiveTransfer(db, merchant, id, { lines: body.lines ?? [] });
    if (params.action === "cancel") return cancelTransfer(db, merchant, id);
    throw new AppError("NOT_FOUND");
  },
);
