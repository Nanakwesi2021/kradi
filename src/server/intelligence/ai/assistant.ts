import "server-only";
import { and, eq, gte, sql } from "drizzle-orm";
import type { Db, Executor } from "../../db/client";
import { aiUsageEvents } from "../../db/schema";
import { AppError } from "../../errors";
import type { MerchantContext } from "../../auth/context";
import { writeAudit } from "../../domain/audit";
import { isEnabled } from "../../admin/flags";
import { getSetting } from "../../admin/settings";
import { log } from "../../log";
import { TOOL_STAGE, type AiToolName } from "./catalog";
import { cleanQuestion, looksLikeInjection, minimiseForProvider } from "./guard";
import { CLASSIFIER_SYSTEM, classifierPrompt, parseIntent, parseModelIntent, type Intent } from "./intent";
import { estimateCostMicros, getModelAdapter } from "./provider";
import { CLASSIFIER_PROMPT_VERSION } from "./prompts";
import { runTool, type ToolResult } from "./tools";

/**
 * Merchant assistant (Phase 12 §30–§34, §36–§37, §41, §48–§50).
 *
 *   question → clean → intent (rules; model only as a classifier fallback)
 *     → tool chosen by code → tool permission (staff role) → shop-scoped query
 *     → answer = translation key + exact database values + sources
 *     → usage record (no prompt text) → audit for proposals
 *
 * The model, when one is configured and allowed, sees only a minimised copy
 * of the question (no digits, phones, references) and may only return one
 * of the read intents; its output is schema-validated. It never sees shop
 * data, never chooses a tool by name, never produces a number, and never
 * executes anything. If it fails, times out or is over budget, the rules
 * answer alone. Nothing in the assistant writes to the ledger.
 */
export type AssistantStatus = "answered" | "needs_confirmation" | "clarify" | "not_understood" | "denied" | "quota_exceeded";

export interface AssistantReply extends Partial<ToolResult> {
  status: AssistantStatus;
  intent: Intent["kind"];
  engine: "rules" | "model";
  tool: AiToolName | null;
  /** Clarification choices: each is a translated follow-up question the parser understands. */
  options?: { key: string }[];
}

const INTENT_TOOL: Record<Intent["kind"], ((i: Intent) => AiToolName) | null> = {
  collected: (i) => (i.kind === "collected" && i.period === "today" ? "read_today_totals" : "read_period_collected"),
  credit_given: (i) => (i.kind === "credit_given" && i.period === "today" ? "read_today_totals" : "read_period_collected"),
  outstanding: () => "read_outstanding",
  recent_payments: () => "read_recent_payments",
  daily_summary: () => "read_daily_summary",
  howto: () => "explain_feature",
  record_payment: () => "propose_payment",
  money_ambiguous: null,
  unknown: null,
};

const MODEL_TIMEOUT_MS = 4_000;

function utcDayStart(now: Date) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

/** Requests this shop made today (all engines) — the per-shop quota. */
async function shopRequestsToday(db: Executor, shopId: string, now: Date) {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(aiUsageEvents).where(and(eq(aiUsageEvents.shopId, shopId), gte(aiUsageEvents.createdAt, utcDayStart(now))));
  return r?.n ?? 0;
}
/** Estimated model spend platform-wide today — the budget ceiling. */
export async function platformSpendToday(db: Executor, now = new Date()) {
  const [r] = await db.select({ s: sql<number>`coalesce(sum(${aiUsageEvents.costMicros}), 0)::int` }).from(aiUsageEvents).where(gte(aiUsageEvents.createdAt, utcDayStart(now)));
  return r?.s ?? 0;
}

async function record(
  db: Executor,
  ctx: MerchantContext,
  e: { intent: string | null; provider: string; model: string; status: string; policy: string; requested: string[]; executed: string[]; inTok?: number; outTok?: number; ms: number; cost?: number; promptVersion?: string | null },
) {
  const minimal = (await getSetting(db, "ai_logging_level")) === "minimal";
  await db.insert(aiUsageEvents).values({
    shopId: ctx.shop.id,
    userId: ctx.userId,
    feature: "merchant_assistant",
    intent: e.intent,
    provider: e.provider,
    model: e.model,
    status: e.status,
    policyDecision: e.policy,
    toolsRequested: minimal ? [] : e.requested,
    toolsExecuted: minimal ? [] : e.executed,
    inputTokens: e.inTok ?? 0,
    outputTokens: e.outTok ?? 0,
    latencyMs: e.ms,
    costMicros: e.cost ?? 0,
    promptVersion: e.promptVersion ?? null,
  });
}

/**
 * Phase 18 §27: before a question may leave KREDI, any word that is part of a
 * customer name in this shop is replaced by [name]. Intent classification
 * never needs a name. One query on the shop's own accounts.
 */
export async function stripCustomerNames(db: Executor, shopId: string, text: string): Promise<string> {
  const tokens = [...new Set(text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3))].slice(0, 40);
  if (!tokens.length) return text;
  const rows = (
    (await db.execute(sql`
      select distinct w from customer_accounts a, unnest(regexp_split_to_array(lower(a.display_name), '[[:space:][:punct:]]+')) w
      where a.shop_id = ${shopId} and w in (${sql.join(tokens.map((t) => sql`${t}`), sql`, `)})`)) as unknown as { rows: { w: string }[] }
  ).rows.map((r) => r.w);
  if (!rows.length) return text;
  const names = new Set(rows);
  return text.replace(/[\p{L}\p{N}]+/gu, (w) => (names.has(w.toLowerCase()) ? "[name]" : w));
}

export async function askAssistant(db: Db, ctx: MerchantContext, rawQuestion: string, opts: { now?: Date } = {}): Promise<AssistantReply> {
  const now = opts.now ?? new Date();
  const started = Date.now();
  if (!(await isEnabled(db, "merchant_assistant", ctx.shop.id))) throw new AppError("FORBIDDEN", { reason: "feature_disabled", flag: "merchant_assistant" });
  const q = cleanQuestion(rawQuestion);
  if (!q) throw new AppError("VALIDATION", { fields: { question: "invalid" } });

  const quota = await getSetting(db, "ai_daily_requests_per_shop");
  if ((await shopRequestsToday(db, ctx.shop.id, now)) >= quota) {
    await record(db, ctx, { intent: null, provider: "none", model: "rules", status: "refused", policy: "quota_exceeded", requested: [], executed: [], ms: Date.now() - started });
    return { status: "quota_exceeded", intent: "unknown", engine: "rules", tool: null, sources: [] };
  }

  // 1. Intent: rules first.
  let intent = parseIntent(q);
  let engine: AssistantReply["engine"] = "rules";
  let provider = "none";
  let modelName = "rules";
  let inTok = 0;
  let outTok = 0;
  let cost = 0;
  let modelStatus: string | null = null;
  let promptVersion: string | null = null;

  // 2. Optional classifier fallback, only for read intents, within budget.
  if (intent.kind === "unknown" && (await isEnabled(db, "ai_model_provider"))) {
    const model = await getSetting(db, "ai_model");
    const adapter = getModelAdapter(model);
    const budget = await getSetting(db, "ai_daily_budget_micros");
    if (!adapter) modelStatus = "not_configured";
    else if ((await platformSpendToday(db, now)) >= budget) modelStatus = "budget_exceeded";
    else {
      provider = adapter.provider;
      modelName = adapter.model;
      try {
        promptVersion = CLASSIFIER_PROMPT_VERSION;
        const outgoing = await stripCustomerNames(db, ctx.shop.id, minimiseForProvider(q));
        const res = await adapter.complete({ system: CLASSIFIER_SYSTEM, user: classifierPrompt(outgoing), maxTokens: 60, timeoutMs: MODEL_TIMEOUT_MS });
        inTok = res.inputTokens;
        outTok = res.outputTokens;
        cost = estimateCostMicros(adapter.model, inTok, outTok);
        const parsed = parseModelIntent(res.text);
        if (parsed) {
          intent = parsed;
          engine = "model";
          modelStatus = "ok";
        } else modelStatus = "rejected_output";
      } catch (e) {
        modelStatus = "provider_error";
        log.warn("ai.model_failed", { shopId: ctx.shop.id, provider, model: modelName, error: e instanceof Error ? e.message : "error" });
      }
    }
  }

  if (intent.kind === "money_ambiguous") {
    await record(db, ctx, { intent: "money_ambiguous", provider, model: modelName, status: modelStatus ?? "ok", policy: "clarify", requested: [], executed: [], inTok, outTok, ms: Date.now() - started, cost, promptVersion });
    return { status: "clarify", intent: "money_ambiguous", engine, tool: null, answer: { key: "assistant.a.money_ambiguous", vars: {} }, options: [{ key: "assistant.opt.outstanding" }, { key: "assistant.opt.collected_month" }], sources: [] };
  }

  const pick = INTENT_TOOL[intent.kind];
  const tool = pick ? pick(intent) : null;
  const flags = looksLikeInjection(q) ? "+injection_hint" : "";
  if (!tool) {
    await record(db, ctx, { intent: "unknown", provider, model: modelName, status: modelStatus ?? "ok", policy: `not_understood${flags}`, requested: [], executed: [], inTok, outTok, ms: Date.now() - started, cost, promptVersion });
    return { status: "not_understood", intent: "unknown", engine, tool: null, answer: { key: "assistant.a.not_understood", vars: {} }, sources: [] };
  }

  // 3. Tool allow-list (admin setting), then the tool's own permission.
  const allowed = (await getSetting(db, "ai_allowed_tools")).split(",").map((t) => t.trim());
  if (!allowed.includes(tool)) {
    await record(db, ctx, { intent: intent.kind, provider, model: modelName, status: "refused", policy: `tool_disabled${flags}`, requested: [tool], executed: [], inTok, outTok, ms: Date.now() - started, cost, promptVersion });
    return { status: "denied", intent: intent.kind, engine, tool, answer: { key: "assistant.a.tool_disabled", vars: {} }, sources: [] };
  }
  const args = intent.kind === "collected" || intent.kind === "credit_given" ? { period: intent.period } : intent.kind === "howto" ? { topic: intent.topic } : intent.kind === "record_payment" ? { amountMinor: intent.amountMinor, customer: intent.customer } : {};
  let result: ToolResult;
  try {
    result = await runTool(db, ctx, tool, args);
  } catch (e) {
    if (e instanceof AppError && e.code === "FORBIDDEN") {
      await record(db, ctx, { intent: intent.kind, provider, model: modelName, status: "refused", policy: `permission_denied${flags}`, requested: [tool], executed: [], inTok, outTok, ms: Date.now() - started, cost, promptVersion });
      return { status: "denied", intent: intent.kind, engine, tool, answer: { key: (e.details?.reason as string) === "shop_suspended" ? "assistant.a.shop_suspended" : "assistant.a.denied", vars: {} }, sources: [] };
    }
    throw e;
  }

  const stage = TOOL_STAGE[tool];
  const status: AssistantStatus = result.proposal ? "needs_confirmation" : result.candidates ? "clarify" : "answered";
  await record(db, ctx, { intent: intent.kind, provider, model: modelName, status: modelStatus ?? "ok", policy: `${stage}${flags}`, requested: [tool], executed: [tool], inTok, outTok, ms: Date.now() - started, cost, promptVersion });
  if (result.proposal) {
    // RECOMMEND stage: the proposal is audited; EXECUTE is the payment endpoint after the merchant confirms.
    await writeAudit(db, {
      shopId: ctx.shop.id,
      actorUserId: ctx.userId,
      action: "ai.action_proposed",
      entityType: "customer_account",
      entityId: result.proposal.accountId,
      requestId: ctx.requestId,
      metadata: { action: "record_payment", amountMinor: result.proposal.amountMinor, operationId: result.proposal.operationId, engine },
    });
  }
  return { status, intent: intent.kind, engine, tool, ...result };
}
