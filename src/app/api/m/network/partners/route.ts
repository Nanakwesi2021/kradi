import { z } from "zod";
import { route } from "@/server/api/handler";
import { installPartner } from "@/server/network/partners";
import { PARTNER_SCOPES } from "@/server/network/model";

/** Owner grants one partner access to this shop with explicit, read-only scopes. */
export const POST = route({ auth: "merchant", body: z.object({ clientId: z.string().min(4).max(60), scopes: z.array(z.enum(PARTNER_SCOPES)).min(1).max(PARTNER_SCOPES.length), confirm: z.literal(true).optional() }).strict() }, ({ db, merchant, body }) =>
  installPartner(db, merchant, { clientId: body.clientId, scopes: body.scopes }),
);
