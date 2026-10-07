import { route } from "@/server/api/handler";
import { partnerFromRequest, partnerTransactions } from "@/server/network/partners";

export const GET = route({ auth: "none" }, async ({ db, req, requestId }) => {
  const p = await partnerFromRequest(db, req, "transaction:read", requestId);
  const u = new URL(req.url);
  return partnerTransactions(db, p, { since: u.searchParams.get("since") ?? undefined, after: u.searchParams.get("after") ?? undefined, limit: Number(u.searchParams.get("limit") ?? 100) || 100 }, requestId);
});
