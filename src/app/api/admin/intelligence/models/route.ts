import { route } from "@/server/api/handler";
import { listModels } from "@/server/intelligence/registry";
import { modelHealth } from "@/server/intelligence/evaluation";
import { feedbackSummary } from "@/server/intelligence/feedback";

/** Model registry, deployment state, stored evaluation, drift, feedback (Phase 18 §21–§25). Read-only. */
export const GET = route({ auth: "admin", permission: "intelligence.view" }, async ({ db, actor }) => ({ models: await listModels(db, actor), health: await modelHealth(db, actor), feedback: await feedbackSummary(db) }));
