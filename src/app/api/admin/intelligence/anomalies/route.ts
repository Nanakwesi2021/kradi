import { route } from "@/server/api/handler";
import { listAnomalies } from "@/server/intelligence/anomalies";

export const GET = route({ auth: "admin", permission: "intelligence.view" }, ({ db, actor, req }) => {
  const sp = new URL(req.url).searchParams;
  const pick = (k: string) => sp.get(k) ?? undefined;
  return listAnomalies(db, actor, { status: pick("status"), category: pick("category"), severity: pick("severity"), shopId: pick("shopId"), cursor: sp.get("cursor") });
});
