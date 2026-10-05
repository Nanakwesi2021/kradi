import { route } from "@/server/api/handler";
import { dailySummary, merchantInsights } from "@/server/intelligence/insights";

/** Daily summary + prioritised insights (Phase 12 §5–§6). Deterministic, read-only, shop-scoped. */
export const GET = route({ auth: "merchant" }, async ({ db, merchant }) => {
  const insights = await merchantInsights(db, merchant);
  return { enabled: insights !== null, summary: insights ? await dailySummary(db, merchant) : null, insights: insights?.items ?? [], total: insights?.total ?? 0 };
});
