import { route } from "@/server/api/handler";
import { runAnomalyDetection } from "@/server/intelligence/anomalies";
import { adminAudit, authorizeAdmin } from "@/server/admin/core";

/** Run the detectors now (same code as the scheduler). Creates review records only. */
export const POST = route({ auth: "admin" }, async ({ db, actor }) => {
  const admin = await authorizeAdmin(db, actor, "intelligence.review", { entityType: "anomaly_detection" });
  const result = await runAnomalyDetection(db);
  await adminAudit(db, admin, { action: "intelligence.detection_run", permission: "intelligence.review", entityType: "anomaly_detection", metadata: { created: result.created } });
  return result;
});
