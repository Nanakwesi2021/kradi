import { z } from "zod";
import { route } from "@/server/api/handler";
import { syncStatus } from "@/server/domain/sync";

/** Device catch-up: what became of operations it still holds as refused/failed (this shop only). */
export const POST = route({ auth: "merchant", body: z.object({ operationIds: z.array(z.string().uuid()).max(200), shopId: z.string().uuid().optional() }).strict() }, ({ db, merchant, body }) =>
  syncStatus(db, merchant, body.operationIds, body.shopId),
);
