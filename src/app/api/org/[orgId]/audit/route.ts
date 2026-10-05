import { route } from "@/server/api/handler";
import { orgContext } from "@/server/org/scope";
import { orgAudit } from "@/server/org/reports";

export const GET = route({ auth: "user" }, async ({ db, actor, params, req }) => {
  const sp = new URL(req.url).searchParams;
  const shopId = sp.get("shopId");
  return { items: await orgAudit(db, await orgContext(db, actor, params.orgId), { before: sp.get("before") ?? undefined, shopId: shopId && /^[0-9a-f-]{36}$/.test(shopId) ? shopId : undefined }) };
});
