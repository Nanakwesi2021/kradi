import { route } from "@/server/api/handler";
import { adminRecentRejections } from "@/server/domain/reconciliation";

/** Platform admin only. Recent rejected financial operations. */
export const GET = route({ auth: "admin" }, async ({ db, actor, req }) => {
  const sp = new URL(req.url).searchParams;
  return { items: await adminRecentRejections(db, actor, { shopId: sp.get("shopId") ?? undefined }) };
});
