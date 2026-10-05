import { route } from "@/server/api/handler";
import { getAuthoritativeFinancialMetrics, getMerchantFunnel } from "@/server/analytics/activation";

export const GET = route(
  { auth: "admin", permission: "report.view" },
  async ({ db, actor }) => {
    const [funnel, financial] = await Promise.all([
      getMerchantFunnel(db, actor),
      getAuthoritativeFinancialMetrics(db, actor),
    ]);
    return { funnel, financial };
  },
);
