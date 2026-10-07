import { z } from "zod";
import { route } from "@/server/api/handler";
import { startCount } from "@/server/commerce/inventory";

export const POST = route({ auth: "merchant", body: z.object({ locationId: z.string().uuid().optional() }).strict() }, ({ db, merchant, body }) => startCount(db, merchant, body));
