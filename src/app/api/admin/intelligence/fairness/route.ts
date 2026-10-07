import { route } from "@/server/api/handler";
import { AppError } from "@/server/errors";
import { requireAdminPermission } from "@/server/admin/core";
import { fairnessReport } from "@/server/intelligence/evaluation";

const MODELS = ["merchant-health", "repayment-pattern", "payment-delay"] as const;

/** Adverse-output rates by merchant language and shop size (Phase 18 §26). Prompts for review, not verdicts. */
export const GET = route({ auth: "admin", permission: "intelligence.view" }, ({ db, actor, req }) => {
  requireAdminPermission(actor, "intelligence.view");
  const m = new URL(req.url).searchParams.get("model") ?? "merchant-health";
  if (!(MODELS as readonly string[]).includes(m)) throw new AppError("VALIDATION", { fields: { model: "unknown" } });
  return fairnessReport(db, m as (typeof MODELS)[number]);
});
