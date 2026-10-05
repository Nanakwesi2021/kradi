import { timingSafeEqual } from "node:crypto";
import { getDb } from "@/server/db/client";
import { JOBS, type JobName } from "@/server/jobs/runner";
import { runNamedJob } from "@/server/jobs";

/**
 * Scheduler entry point for every background job (Phase 16 §21):
 *   POST /api/internal/jobs/{notifications|webhooks|intelligence|integrity|maintenance}[?full=1]
 * Schedule: docs/QUEUE_ARCHITECTURE.md. Each run is recorded in job_runs and
 * never overlaps itself. Disabled (404) unless KREDI_CRON_SECRET is set;
 * requires `Authorization: Bearer <secret>`.
 */
export async function POST(req: Request, ctx: { params: Promise<{ job: string }> }) {
  const secret = process.env.KREDI_CRON_SECRET;
  if (!secret) return new Response(null, { status: 404 });
  const given = Buffer.from(req.headers.get("authorization")?.replace(/^Bearer /, "") ?? "");
  const want = Buffer.from(secret);
  if (given.length !== want.length || !timingSafeEqual(given, want)) return Response.json({ error: { code: "FORBIDDEN" } }, { status: 403 });
  const { job } = await ctx.params;
  if (!(job in JOBS)) return Response.json({ error: { code: "NOT_FOUND" } }, { status: 404 });
  const db = await getDb();
  const out = await runNamedJob(db, job as JobName, { full: new URL(req.url).searchParams.get("full") === "1" });
  return Response.json({ data: out }, { status: out.status === "failed" ? 500 : 200, headers: { "Cache-Control": "no-store" } });
}
