import { route } from "@/server/api/handler";
import { query } from "@/server/api/params";
import { AppError } from "@/server/errors";
import { inventoryReport, procurementReport, salesReport } from "@/server/commerce/reports";

export const GET = route({ auth: "merchant" }, ({ db, merchant, params, req }) => {
  const q = query(req);
  if (params.kind === "sales") return salesReport(db, merchant, { from: q.from, to: q.to });
  if (params.kind === "inventory") return inventoryReport(db, merchant);
  if (params.kind === "procurement") return procurementReport(db, merchant, { from: q.from, to: q.to });
  throw new AppError("NOT_FOUND");
});
