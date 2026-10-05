import { route } from "@/server/api/handler";
import { JOBS, type JobName } from "@/server/jobs/runner";
import { runNamedJob } from "@/server/jobs";
import { AppError } from "@/server/errors";
import { writeAudit } from "@/server/domain/audit";

/** Operator: run a job now (same lock as the scheduler: never in parallel with itself). */
export const POST = route({ auth: "admin", permission: "notification.retry" }, async ({ db, actor, params }) => {
  if (!params.job || !(params.job in JOBS)) throw new AppError("NOT_FOUND");
  const out = await runNamedJob(db, params.job as JobName);
  await writeAudit(db, { shopId: null, actorUserId: actor.userId, action: "admin.integrity_run", entityType: "job_run", entityId: out.runId ?? undefined, requestId: actor.requestId, metadata: { job: params.job, status: out.status } });
  return { runId: out.runId, status: out.status };
});
