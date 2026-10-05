/**
 * Closed catalogues for the AI layer (Phase 12 §33, §35, §40). Plain
 * constants with no server imports so settings validation, the assistant and
 * the admin UI read the same lists.
 */

/** Assistant tools. Each one has its own staff permission check in tools.ts. */
export const AI_TOOLS = [
  "read_today_totals",
  "read_period_collected",
  "read_outstanding",
  "read_recent_payments",
  "read_daily_summary",
  "explain_feature",
  "propose_payment",
] as const;
export type AiToolName = (typeof AI_TOOLS)[number];

/**
 * Action policy stages (§33). A tool is READ (returns authorised data),
 * RECOMMEND (returns a proposal the user must confirm), never EXECUTE: the
 * existing deterministic endpoints execute, after the user confirms.
 */
export const TOOL_STAGE: Record<AiToolName, "read" | "recommend"> = {
  read_today_totals: "read",
  read_period_collected: "read",
  read_outstanding: "read",
  read_recent_payments: "read",
  read_daily_summary: "read",
  explain_feature: "read",
  propose_payment: "recommend",
};

/** Models the platform may select. The provider adapter is chosen from the prefix. */
export const AI_MODELS = ["claude-haiku-4-5-20251001", "claude-sonnet-5-5"] as const;
export type AiModel = (typeof AI_MODELS)[number];

/** Price per million tokens, in micro-USD, for the cost estimate (§36). Estimates, labelled as such. */
export const MODEL_PRICE_MICROS_PER_MTOK: Record<AiModel, { input: number; output: number }> = {
  "claude-haiku-4-5-20251001": { input: 1_000_000, output: 5_000_000 },
  "claude-sonnet-5-5": { input: 3_000_000, output: 15_000_000 },
};
