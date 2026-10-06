import { z } from "zod";
import { route } from "@/server/api/handler";
import { listRuns, runPaymentReconciliation } from "@/server/finance/reconciliation";
import { requireFlag } from "@/server/admin/flags";

export const GET = route({ auth: "admin", permission: "finance.view" }, async ({ db }) => ({ items: await listRuns(db) }));

/** Run payment reconciliation for a window (deterministic; exceptions, never repairs). */
export const POST = route(
  { auth: "admin", permission: "finance.reconcile", body: z.object({ windowStart: z.string().datetime({ offset: true }), windowEnd: z.string().datetime({ offset: true }) }).strict() },
  async ({ db, actor, body }) => {
    await requireFlag(db, "finance_infrastructure");
    return runPaymentReconciliation(db, actor, { windowStart: new Date(body.windowStart), windowEnd: new Date(body.windowEnd) });
  },
);
