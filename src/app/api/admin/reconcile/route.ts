import { z } from "zod";
import { route } from "@/server/api/handler";
import { runReconciliation } from "@/server/domain/reconciliation";

/** Platform admin only. Reconciles stored balances against the ledger; never repairs. */
export const POST = route({ auth: "admin", body: z.object({ shopId: z.string().uuid().optional() }).strict() }, ({ db, actor, body }) =>
  runReconciliation(db, actor, body),
);
