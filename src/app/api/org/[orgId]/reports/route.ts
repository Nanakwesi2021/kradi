import { route } from "@/server/api/handler";
import { orgContext } from "@/server/org/scope";
import { orgReport, type Period } from "@/server/org/reports";

const PERIODS: Period[] = ["today", "7d", "30d"];
const UUID = /^[0-9a-f-]{36}$/;

/** Shop / region / organization report. Region and shop filters are checked against the caller's scope. */
export const GET = route({ auth: "user" }, async ({ db, actor, params, req }) => {
  const ctx = await orgContext(db, actor, params.orgId);
  const sp = new URL(req.url).searchParams;
  const period = PERIODS.find((p) => p === sp.get("period")) ?? "7d";
  const regionId = sp.get("regionId");
  const shopId = sp.get("shopId");
  return orgReport(db, ctx, { period, regionId: regionId && UUID.test(regionId) ? regionId : undefined, shopId: shopId && UUID.test(shopId) ? shopId : undefined });
});
