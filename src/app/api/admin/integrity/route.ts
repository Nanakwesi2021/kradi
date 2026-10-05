import { route } from "@/server/api/handler";
import { integritySummary, runIntegrityChecks } from "@/server/integrity/checks";
import { writeAudit } from "@/server/domain/audit";

export const GET = route({ auth: "admin", permission: "ledger.reconcile" }, ({ db }) => integritySummary(db));

/** Full integrity run on demand (read-only checks; findings recorded, nothing repaired). */
export const POST = route({ auth: "admin", permission: "ledger.reconcile" }, async ({ db, actor }) => {
  const r = await runIntegrityChecks(db);
  await writeAudit(db, { shopId: null, actorUserId: actor.userId, action: "admin.integrity_run", entityType: "integrity_run", requestId: actor.requestId, metadata: { newFindings: r.newFindings, openCritical: r.openCritical } });
  return r;
});
