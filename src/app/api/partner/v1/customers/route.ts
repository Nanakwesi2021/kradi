import { route } from "@/server/api/handler";
import { partnerCustomers, partnerFromRequest } from "@/server/network/partners";

/** id, the shop's display name, status, created. Never phone, balance, limit or notes. */
export const GET = route({ auth: "none" }, async ({ db, req, requestId }) => {
  const p = await partnerFromRequest(db, req, "customer:read", requestId);
  const u = new URL(req.url);
  return partnerCustomers(db, p, { after: u.searchParams.get("after") ?? undefined, limit: Number(u.searchParams.get("limit") ?? 50) || 50 }, requestId);
});
