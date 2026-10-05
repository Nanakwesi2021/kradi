/** Reachability probe for the offline indicator. No database, no session, no data. */
export function GET() {
  return Response.json({ data: { ok: true } }, { headers: { "Cache-Control": "no-store" } });
}
