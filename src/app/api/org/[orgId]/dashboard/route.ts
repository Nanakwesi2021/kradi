import { route } from "@/server/api/handler";
import { orgContext, requireOrgPermission } from "@/server/org/scope";
import { orgDashboard } from "@/server/org/reports";

export const GET = route({ auth: "user" }, async ({ db, actor, params }) => {
  const ctx = await orgContext(db, actor, params.orgId);
  await requireOrgPermission(db, ctx, "org.view");
  return orgDashboard(db, ctx);
});
