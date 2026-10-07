import { z } from "zod";
import { route } from "@/server/api/handler";
import { revokeShopSharing } from "@/server/network/connections";

export const POST = route({ auth: "user", body: z.object({ shopId: z.string().uuid(), confirm: z.literal(true).optional() }).strict() }, ({ db, actor, body }) => revokeShopSharing(db, actor, body.shopId));
