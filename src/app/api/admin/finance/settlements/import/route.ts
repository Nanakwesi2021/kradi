import { z } from "zod";
import { route } from "@/server/api/handler";
import { importSettlements } from "@/server/finance/settlement";
import { requireFlag } from "@/server/admin/flags";
import { writeAudit } from "@/server/domain/audit";

/** Import the provider's settlement reports dated in [from, to) (sandbox until a provider is approved). */
export const POST = route(
  { auth: "admin", permission: "finance.reconcile", body: z.object({ from: z.string().date(), to: z.string().date() }).strict() },
  async ({ db, actor, body }) => {
    await requireFlag(db, "finance_infrastructure");
    const out = await importSettlements(db, new Date(`${body.from}T00:00:00Z`), new Date(`${body.to}T00:00:00Z`));
    await writeAudit(db, { shopId: null, actorUserId: actor.userId, action: "finance.settlement_imported", entityType: "settlement_import", requestId: actor.requestId, metadata: { from: body.from, to: body.to } });
    return out;
  },
);
