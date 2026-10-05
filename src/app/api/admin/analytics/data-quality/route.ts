import { route } from "@/server/api/handler";
import { runDataQualityAudit } from "@/server/reporting/data-quality";

export const GET = route(
  { auth: "admin", permission: "audit.view" },
  async ({ db, actor }) => {
    const report = await runDataQualityAudit(db, actor);
    return report;
  },
);
