import { readiness } from "@/server/observability/health";

/**
 * Readiness (Phase 16 §9): may this instance receive traffic? Only critical
 * dependencies: the database answers within 2 s and its schema is at least
 * the version this build expects. Providers (SMS, payments, AI) are never
 * part of readiness: their outage degrades features, not the instance.
 * Read-only, no side effects; no internal detail beyond check names.
 */
export async function GET() {
  const r = await readiness();
  return Response.json(r.ok ? { data: r } : { error: r }, { status: r.ok ? 200 : 503, headers: { "Cache-Control": "no-store" } });
}
