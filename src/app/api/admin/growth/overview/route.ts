import { route } from "@/server/api/handler";
import { getGrowthBiDashboard, runAnalyticsDataQualityCheck } from "@/server/growth/bi";

export const GET = route(
  { auth: "admin", permission: "report.view" },
  async ({ db, actor }) => {
    const [dashboard, dataQuality] = await Promise.all([
      getGrowthBiDashboard(db, actor),
      runAnalyticsDataQualityCheck(db),
    ]);

    return {
      dashboard,
      dataQuality,
    };
  },
);
