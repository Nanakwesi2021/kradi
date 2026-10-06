import { route } from "@/server/api/handler";
import { financialReport } from "@/server/finance/reports";
import { AppError } from "@/server/errors";

/** Financial report by domain, with source, statuses, currency, scope (§37–§38). */
export const GET = route({ auth: "admin", permission: "finance.view" }, ({ db, actor, req }) => {
  const sp = new URL(req.url).searchParams;
  const from = new Date(sp.get("from") ?? "");
  const to = new Date(sp.get("to") ?? "");
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) throw new AppError("VALIDATION", { fields: { range: "from_to_required" } });
  const m = sp.get("merchantId");
  return financialReport(db, actor, { from, to, merchantId: m && /^[0-9a-f-]{36}$/i.test(m) ? m : undefined });
});
