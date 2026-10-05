import "server-only";
import type { Db } from "../db/client";
import type { Actor } from "../auth/context";
import { requireAdminPermission } from "../admin/core";
import { adminCan } from "../admin/rbac";
import { anomalyCounts, listAnomalies, ruleFeedback } from "./anomalies";
import { churnOverview } from "./churn";
import { billingIntelligence, errorClusters, incidentCandidates, offlineIntelligence, paymentIntelligence, reconciliationIntelligence, revenueForecast, supportClusters } from "./operations";
import { aiUsageOverview } from "./ai/usage";

/**
 * Admin Intelligence Center (Phase 12 §54): Security, Financial, Operations,
 * Growth, Support and AI, each section loaded only when the admin's role
 * allows it. Read-only; actions (review, create incident, correction) are
 * separate, permissioned calls.
 */
export async function intelligenceCenter(db: Db, actor: Actor, now = new Date()) {
  requireAdminPermission(actor, "intelligence.view");
  const role = actor.adminRole!;
  const open = (...categories: string[]) =>
    Promise.all(categories.map((category) => listAnomalies(db, actor, { category, status: "open" }))).then((rs) =>
      rs.flatMap((r) => r.items).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()).slice(0, 20),
    );
  const [counts, security, financial, reconciliation, operations, errors, candidates, offline, payments, growth, billing, forecast, feedback] = await Promise.all([
    anomalyCounts(db, actor),
    open("security"),
    open("transaction", "reconciliation"),
    reconciliationIntelligence(db, actor, { now }),
    open("operations", "payments"),
    errorClusters(db, actor, { now }),
    incidentCandidates(db, actor, { now }),
    offlineIntelligence(db, actor, { now }),
    paymentIntelligence(db, actor, { now }),
    churnOverview(db, actor, now),
    billingIntelligence(db, actor, { now }),
    revenueForecast(db, actor, { now }),
    ruleFeedback(db, actor),
  ]);
  return {
    counts,
    security,
    financial: { anomalies: financial, reconciliation },
    operations: { anomalies: operations, errors, incidentCandidates: candidates, offline, payments },
    growth: { churn: growth, billing, forecast },
    support: adminCan(role, "support.view") ? await supportClusters(db, actor, { now }) : null,
    ai: adminCan(role, "ai.view") ? await aiUsageOverview(db, actor, { now }) : null,
    ruleFeedback: feedback,
  };
}
