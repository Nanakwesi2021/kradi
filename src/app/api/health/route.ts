import { sql } from "drizzle-orm";
import { getDb } from "@/server/db/client";

/**
 * Health probe for offline indicator, container orchestrators (k8s/docker),
 * and uptime monitors (§45).
 * - Liveness (default): returns 200 immediately without hitting database.
 * - Readiness (?ready=1 or ?probe=readiness): verifies database reachability.
 * Never leaks credentials, stack traces, or internal network topology.
 */
export async function GET(req?: Request) {
  const url = req ? new URL(req.url) : null;
  const checkDb = url ? url.searchParams.get("ready") === "1" || url.searchParams.get("probe") === "readiness" : false;

  if (checkDb) {
    try {
      const db = await getDb();
      await db.execute(sql`SELECT 1`);
      return Response.json(
        { data: { ok: true, ready: true } },
        { headers: { "Cache-Control": "no-store" } },
      );
    } catch {
      return Response.json(
        { error: { ok: false, ready: false } },
        { status: 503, headers: { "Cache-Control": "no-store" } },
      );
    }
  }

  return Response.json(
    { data: { ok: true } },
    { headers: { "Cache-Control": "no-store" } },
  );
}
