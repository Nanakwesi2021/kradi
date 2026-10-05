import { z } from "zod";
import { route } from "@/server/api/handler";
import { switchShop } from "@/server/org/shops";

/** Shop switcher: the server checks the membership and stores the choice on the session. */
export const POST = route({ auth: "user", body: z.object({ shopId: z.string().uuid() }).strict() }, ({ db, actor, body }) => switchShop(db, actor, body.shopId));
