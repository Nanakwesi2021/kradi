/**
 * Liveness (Phase 16 §9): the process answers. Touches no dependency, so a
 * database, SMS or payment outage never makes an orchestrator restart a
 * healthy process.
 */
export function GET() {
  return Response.json({ data: { ok: true } }, { headers: { "Cache-Control": "no-store" } });
}
