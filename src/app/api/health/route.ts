import { readiness } from "@/server/observability/health";

/**
 * Health probe for the offline indicator, orchestrators and uptime monitors (§45).
 * - Default: liveness, no dependency touched (same as /api/health/live).
 * - ?ready=1 or ?probe=readiness: readiness (same as /api/health/ready).
 * Never leaks credentials, stack traces, or internal network topology.
 */
export async function GET(req?: Request) {
  const url = req ? new URL(req.url) : null;
  const ready = url ? url.searchParams.get("ready") === "1" || url.searchParams.get("probe") === "readiness" : false;
  if (ready) {
    const r = await readiness();
    return Response.json(r.ok ? { data: { ok: true, ready: true, checks: r.checks } } : { error: { ok: false, ready: false, checks: r.checks } }, { status: r.ok ? 200 : 503, headers: { "Cache-Control": "no-store" } });
  }
  return Response.json({ data: { ok: true } }, { headers: { "Cache-Control": "no-store" } });
}
