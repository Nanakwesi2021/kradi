import "server-only";
import { gte, lt, sql } from "drizzle-orm";
import type { Db } from "../../db/client";
import { aiUsageEvents } from "../../db/schema";
import type { Actor } from "../../auth/context";
import { requireAdminPermission } from "../../admin/core";
import { getSetting } from "../../admin/settings";
import { isEnabled } from "../../admin/flags";
import { modelProviderStatus } from "./provider";
import { platformSpendToday } from "./assistant";

/** AI cost and usage monitoring (Phase 12 §36, §42, §61). Metadata only: no prompt or answer text exists to show. */
export async function aiUsageOverview(db: Db, actor: Actor, opts: { days?: number; now?: Date } = {}) {
  requireAdminPermission(actor, "ai.view");
  const now = opts.now ?? new Date();
  const since = new Date(now.getTime() - (opts.days ?? 7) * 86_400_000);
  const byModel = await db
    .select({
      feature: aiUsageEvents.feature,
      provider: aiUsageEvents.provider,
      model: aiUsageEvents.model,
      requests: sql<number>`count(*)::int`,
      failures: sql<number>`count(*) filter (where ${aiUsageEvents.status} in ('provider_error','rejected_output'))::int`,
      refused: sql<number>`count(*) filter (where ${aiUsageEvents.status} = 'refused')::int`,
      inputTokens: sql<number>`coalesce(sum(${aiUsageEvents.inputTokens}), 0)::int`,
      outputTokens: sql<number>`coalesce(sum(${aiUsageEvents.outputTokens}), 0)::int`,
      costMicros: sql<number>`coalesce(sum(${aiUsageEvents.costMicros}), 0)::int`,
      p50Ms: sql<number | null>`percentile_cont(0.5) within group (order by ${aiUsageEvents.latencyMs})`,
      p95Ms: sql<number | null>`percentile_cont(0.95) within group (order by ${aiUsageEvents.latencyMs})`,
    })
    .from(aiUsageEvents)
    .where(gte(aiUsageEvents.createdAt, since))
    .groupBy(aiUsageEvents.feature, aiUsageEvents.provider, aiUsageEvents.model);
  const decisions = await db
    .select({ decision: aiUsageEvents.policyDecision, n: sql<number>`count(*)::int` })
    .from(aiUsageEvents)
    .where(gte(aiUsageEvents.createdAt, since))
    .groupBy(aiUsageEvents.policyDecision);
  const model = await getSetting(db, "ai_model");
  return {
    since: since.toISOString(),
    byModel: byModel.map((r) => ({ ...r, p50Ms: r.p50Ms === null ? null : Math.round(Number(r.p50Ms)), p95Ms: r.p95Ms === null ? null : Math.round(Number(r.p95Ms)) })),
    decisions,
    today: { spendMicros: await platformSpendToday(db, now), budgetMicros: await getSetting(db, "ai_daily_budget_micros") },
    controls: {
      providerCallsAllowed: await isEnabled(db, "ai_model_provider"),
      provider: modelProviderStatus(model),
      dailyRequestsPerShop: await getSetting(db, "ai_daily_requests_per_shop"),
      allowedTools: (await getSetting(db, "ai_allowed_tools")).split(","),
      retentionDays: await getSetting(db, "ai_usage_retention_days"),
      loggingLevel: await getSetting(db, "ai_logging_level"),
    },
  };
}

/** Deletes usage metadata older than the retention setting (scheduler). Usage rows are not financial or audit records. */
export async function purgeAiUsage(db: Db, now = new Date()) {
  const days = await getSetting(db, "ai_usage_retention_days");
  const cutoff = new Date(now.getTime() - days * 86_400_000);
  const rows = await db.delete(aiUsageEvents).where(lt(aiUsageEvents.createdAt, cutoff)).returning({ id: aiUsageEvents.id });
  return { deleted: rows.length, cutoff: cutoff.toISOString() };
}
