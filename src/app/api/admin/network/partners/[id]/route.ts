import { z } from "zod";
import { route } from "@/server/api/handler";
import { reviewPartner } from "@/server/network/partners";
import { PARTNER_LIFECYCLE } from "@/server/network/model";
import { uuid } from "@/lib/validation";
import { AppError } from "@/server/errors";

/** Partner review step (network.manage + step-up). The client secret appears once, on the move to sandbox. */
export const POST = route(
  {
    auth: "admin",
    permission: "network.manage",
    body: z.object({ to: z.enum(PARTNER_LIFECYCLE), reason: z.string().trim().min(5).max(500), approvedScopes: z.array(z.string().max(40)).max(10).optional(), securityReview: z.record(z.string(), z.boolean()).optional(), confirm: z.literal(true).optional() }).strict(),
  },
  ({ db, actor, params, body }) => {
    const id = uuid.safeParse(params.id);
    if (!id.success) throw new AppError("NOT_FOUND");
    return reviewPartner(db, actor, id.data, body);
  },
);
