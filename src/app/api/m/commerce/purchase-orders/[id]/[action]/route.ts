import { z } from "zod";
import { route } from "@/server/api/handler";
import { idParam } from "@/server/api/params";
import { AppError } from "@/server/errors";
import { approvePurchaseOrder, cancelPurchaseOrder, markOrdered, receivePurchaseOrder, setPaymentStatus, submitPurchaseOrder } from "@/server/commerce/procurement";
import { operationId } from "@/lib/validation";

/** submit | approve | ordered | cancel | receive | payment — every transition authorized in the domain service. */
export const POST = route(
  { auth: "merchant", body: z.object({ reason: z.string().trim().max(200).optional(), operationId: operationId.optional(), lines: z.array(z.object({ productId: z.string().uuid(), qtyMilli: z.number().int().nonnegative().max(1_000_000_000) }).strict()).max(200).optional(), paymentStatus: z.enum(["unpaid", "partial", "paid"]).optional() }).strict() },
  ({ db, merchant, params, body }) => {
    const id = idParam(params);
    switch (params.action) {
      case "submit":
        return submitPurchaseOrder(db, merchant, id);
      case "approve":
        return approvePurchaseOrder(db, merchant, id, body.reason);
      case "ordered":
        return markOrdered(db, merchant, id);
      case "cancel":
        return cancelPurchaseOrder(db, merchant, id, body.reason ?? "");
      case "receive":
        if (!body.operationId || !body.lines) throw new AppError("VALIDATION", { fields: { lines: "required" } });
        return receivePurchaseOrder(db, merchant, id, { operationId: body.operationId, lines: body.lines });
      case "payment":
        if (!body.paymentStatus) throw new AppError("VALIDATION", { fields: { paymentStatus: "required" } });
        return setPaymentStatus(db, merchant, id, body.paymentStatus);
    }
    throw new AppError("NOT_FOUND");
  },
);
