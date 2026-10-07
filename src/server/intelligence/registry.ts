import "server-only";
import { desc, eq } from "drizzle-orm";
import type { Db, Executor } from "../db/client";
import { modelDeploymentEvents, modelDeployments } from "../db/schema";
import { AppError } from "../errors";
import type { Actor } from "../auth/context";
import { authorizeAdmin, requireAdminPermission } from "../admin/core";
import { writeAudit } from "../domain/audit";
import { sha256 } from "../secret";
import { CLASSIFIER_SYSTEM } from "./ai/intent";
import { CLASSIFIER_PROMPT_VERSION } from "./ai/prompts";

export { CLASSIFIER_PROMPT_VERSION };

/**
 * Model registry (Phase 18 §21–§22, §53, §60, §74). Every rule set,
 * statistical estimator and prompt that produces intelligence is registered
 * here with its versions, lifecycle status and model card. The registry is
 * code (reviewed like code); which version is ACTIVE or SHADOW is database
 * state (`model_deployments`), changed only through `setDeployment`, audited
 * in `model_deployment_events` (append-only), and reversible (`rollback`).
 *
 * Lifecycle: EXPERIMENTAL → VALIDATING → SHADOW → ACTIVE → DEPRECATED → RETIRED.
 * A version may serve users (active) only when its status is ACTIVE or
 * DEPRECATED; EXPERIMENTAL / VALIDATING / SHADOW versions may only run in shadow.
 */
export type Lifecycle = "EXPERIMENTAL" | "VALIDATING" | "SHADOW" | "ACTIVE" | "DEPRECATED" | "RETIRED";
export type ModelType = "rules" | "statistical" | "llm_prompt";

export interface ModelVersion {
  version: string;
  status: Lifecycle;
  introduced: string;
  notes: string;
  /** For prompts: first 16 chars of the base64url sha256 of the exact text. A test fails if the text changes without a new version. */
  contentHash?: string;
}

export interface ModelCard {
  purpose: string;
  scope: string;
  inputs: string[];
  outputs: string[];
  limitations: string[];
  knownBiases: string[];
  dataPeriod: string;
  evaluation: string;
  /** Who sees the output. Internal-only outputs are never shown to merchants or customers. */
  audience: "admin" | "merchant" | "finance";
  highImpact: boolean;
}

export interface RegisteredModel {
  id: string;
  type: ModelType;
  owner: string;
  versions: ModelVersion[];
  /** Deployment used until someone changes it. */
  defaults: { active: string | null; shadow: string | null };
  card: ModelCard;
}

export const PROMPT_HASH = (text: string) => sha256(text).slice(0, 16);


export const REGISTRY: readonly RegisteredModel[] = [
  {
    id: "assistant-intent-rules",
    type: "rules",
    owner: "platform_owner",
    versions: [
      { version: "intent-rules/1", status: "RETIRED", introduced: "2026-09 (Phase 12)", notes: "EN/FR/AR/Darija regex parser. Golden set golden/1: 0.935 (43/46). Replaced in code by v2; rollback = revert the Phase 18 intent.ts change" },
      { version: "intent-rules/2", status: "ACTIVE", introduced: "2026-10 (Phase 18)", notes: "v1 + negation ('who hasn't paid' → outstanding), 'credit did I give', French accent boundary, 'how much money' → clarify" },
    ],
    defaults: { active: "intent-rules/2", shadow: null },
    card: {
      purpose: "Map a merchant's question to one of a closed list of read intents or a payment proposal.",
      scope: "Merchant assistant, one shop, the asking staff member's permissions.",
      inputs: ["question text (≤ 300 chars, cleaned)"],
      outputs: ["intent (closed set)", "period", "how-to topic", "amount + customer words (proposal only)"],
      limitations: ["Unrecognised phrasing returns 'not understood' (never a guess)", "Darija coverage is partial"],
      knownBiases: ["Accuracy differs by language: measured per language in MODEL_EVALUATION.md (golden set)"],
      dataPeriod: "Hand-written; golden set 2026-10",
      evaluation: "tests/phase18/golden.test.ts → docs/perf/phase18-golden.json",
      audience: "merchant",
      highImpact: false,
    },
  },
  {
    id: "assistant-intent-classifier",
    type: "llm_prompt",
    owner: "platform_owner",
    versions: [{ version: CLASSIFIER_PROMPT_VERSION, status: "EXPERIMENTAL", introduced: "2026-09 (Phase 12)", notes: "Fallback classifier; not evaluated on a real provider", contentHash: "B0dE4mwiEAZ9tkkp" }],
    defaults: { active: null, shadow: null },
    card: {
      purpose: "Classify a question the rules did not understand into one READ intent (never an action, amount or name).",
      scope: "Only when `ai_model_provider` is on, a provider is configured and the budget allows.",
      inputs: ["minimised question: no digits, phones, emails, references, tokens or customer names"],
      outputs: ["intent JSON validated against a strict schema; anything else is rejected"],
      limitations: ["NOT EVALUATED on a real provider (none configured)", "Model choice is a setting"],
      knownBiases: ["Unknown until evaluated per language"],
      dataPeriod: "n/a",
      evaluation: "Required before use: labelled set ≥ 300 questions per language (AI_GOVERNANCE.md)",
      audience: "merchant",
      highImpact: false,
    },
  },
  {
    id: "anomaly-rules",
    type: "rules",
    owner: "security_admin",
    versions: [{ version: "anomaly-rules/1", status: "ACTIVE", introduced: "2026-09 (Phase 12), extended Phase 17", notes: "18 SQL detectors with written thresholds" }],
    defaults: { active: "anomaly-rules/1", shadow: null },
    card: {
      purpose: "Signals for people to review: transaction, security, operations, payments, reconciliation.",
      scope: "Platform; findings scoped to a shop where relevant.",
      inputs: ["ledger, OTP, sign-ups, admin denials, webhooks, payments, notifications, sync, refunds, adjustments"],
      outputs: ["review record: what, why, evidence, next step, severity"],
      limitations: ["Precision only measurable from human reviews (≥ 10 per rule)"],
      knownBiases: ["Volume thresholds fire more on busy shops; see FRAUD_SIGNAL_ENGINE.md"],
      dataPeriod: "Rolling windows (1 h – 90 days)",
      evaluation: "Rule tests; review outcomes (ruleFeedback)",
      audience: "admin",
      highImpact: true,
    },
  },
  {
    id: "churn-rules",
    type: "rules",
    owner: "platform_owner",
    versions: [{ version: "churn-rules/1", status: "ACTIVE", introduced: "2026-09 (Phase 12)", notes: "8 written signals → LOW/MEDIUM/HIGH" }],
    defaults: { active: "churn-rules/1", shadow: null },
    card: {
      purpose: "Which merchants may become inactive, with the reasons, for a person to decide on outreach.",
      scope: "Admin only.",
      inputs: ["activity trend, last login, customers, support, sync refusals, subscription, failed messages"],
      outputs: ["LOW / MEDIUM / HIGH + reasons + recommendations"],
      limitations: ["No labelled churn outcomes exist: not a trained model, no accuracy claim"],
      knownBiases: ["New merchants have little history and can read as 'onboarding incomplete'"],
      dataPeriod: "7–30 day windows",
      evaluation: "Rule tests; outcome tracking via merchant-health predictions",
      audience: "admin",
      highImpact: false,
    },
  },
  {
    id: "merchant-health",
    type: "rules",
    owner: "platform_owner",
    versions: [{ version: "merchant-health/1", status: "ACTIVE", introduced: "2026-10 (Phase 18)", notes: "Feature-based states HEALTHY/STABLE/AT_RISK/DORMANT" }],
    defaults: { active: "merchant-health/1", shadow: null },
    card: {
      purpose: "Operational health of a shop for the KREDI success team. Not a credit, eligibility or customer score.",
      scope: "Admin only; one shop.",
      inputs: ["shop features v1 (activity, customers, logins, sync, support, subscription, digital payments)"],
      outputs: ["HEALTHY / STABLE / AT_RISK / DORMANT + the signals that decided it"],
      limitations: ["Thresholds are judgement, not fitted", "Seasonal shops read as declining in their low season"],
      knownBiases: ["Small shops have fewer transactions: absolute thresholds are avoided; changes are relative"],
      dataPeriod: "7, 14 and 30 day windows",
      evaluation: "Outcome = still active 30 days later (stored predictions); fairness by language and size",
      audience: "admin",
      highImpact: false,
    },
  },
  {
    id: "repayment-pattern",
    type: "statistical",
    owner: "platform_owner",
    versions: [{ version: "repayment-pattern/1", status: "SHADOW", introduced: "2026-10 (Phase 18)", notes: "Customer's own repayment intervals; 'behind usual pattern' when the gap exceeds 1.5 × the 75th percentile" }],
    defaults: { active: null, shadow: "repayment-pattern/1" },
    card: {
      purpose: "Tell a merchant which customers are later than their own usual repayment rhythm.",
      scope: "One merchant–customer relationship. Never compared across merchants; never shown to the customer.",
      inputs: ["customer features v1: repayment intervals, days since last payment, outstanding balance"],
      outputs: ["within pattern / behind pattern / insufficient history, with the facts"],
      limitations: ["Needs ≥ 3 past payments", "Server time only (device time is untrusted)"],
      knownBiases: ["Customers who pay in cash irregularly by habit look 'behind' more often"],
      dataPeriod: "365 days of the relationship",
      evaluation: "Shadow first; outcome = payment within 14 days",
      audience: "merchant",
      highImpact: false,
    },
  },
  {
    id: "payment-delay",
    type: "statistical",
    owner: "platform_owner",
    versions: [
      { version: "payment-delay/1", status: "SHADOW", introduced: "2026-10 (Phase 18)", notes: "Empirical conditional survival on the customer's own intervals (≥ 3 comparable intervals)" },
      { version: "payment-delay/2", status: "RETIRED", introduced: "2026-10 (Phase 18)", notes: "v1 shrunk toward the shop's pooled COMPLETED intervals (k = 5). Retired after shadow evaluation: right-censoring bias, under-predicts delay (MODEL_EVALUATION.md)" },
      { version: "payment-delay/3", status: "SHADOW", introduced: "2026-10 (Phase 18)", notes: "v2 with a Kaplan–Meier shop prior that counts open gaps of customers who still owe (censoring-aware)" },
    ],
    defaults: { active: null, shadow: "payment-delay/3" },
    card: {
      purpose: "Estimate the probability that no repayment arrives in the next 14 days, from the relationship's own history.",
      scope: "One merchant–customer relationship. Internal until promoted; never a credit score; never decides anything.",
      inputs: ["the customer's repayment intervals", "days since last payment", "(v3) the shop's completed intervals and open gaps (Kaplan–Meier)"],
      outputs: ["probability, sample size n, 90% Wilson interval, expected further delay range (days)"],
      limitations: ["Says nothing about why", "Ignores amounts", "Unstable with < 5 intervals (v1 refuses; v3 leans on the shop)"],
      knownBiases: ["Shops with seasonal customers inflate the probability in low season"],
      dataPeriod: "365 days",
      evaluation: "Backtest (Brier, calibration, AUC, precision/recall at 0.5) on synthetic data; outcomes recorded in shadow",
      audience: "merchant",
      highImpact: false,
    },
  },
  {
    id: "reconciliation-priority",
    type: "rules",
    owner: "finance_admin",
    versions: [{ version: "recon-priority/1", status: "ACTIVE", introduced: "2026-10 (Phase 18)", notes: "Severity, amount, age, repetition → CRITICAL/HIGH/MEDIUM/LOW; grouping; match suggestions" }],
    defaults: { active: "recon-priority/1", shadow: null },
    card: {
      purpose: "Order the finance team's reconciliation work and suggest candidates to look at.",
      scope: "Finance admins; Phase 17 exceptions (flag-gated).",
      inputs: ["reconciliation exceptions", "payment attempts (for match candidates)"],
      outputs: ["priority + score breakdown; groups; candidate matches (never applied)"],
      limitations: ["Suggestions are by amount and time only, hence never applied automatically"],
      knownBiases: ["Large amounts rank first: a small systematic error can wait longer"],
      dataPeriod: "Open exceptions",
      evaluation: "Rule tests; feedback on suggestions",
      audience: "finance",
      highImpact: true,
    },
  },
  {
    id: "reminder-policy",
    type: "rules",
    owner: "platform_owner",
    versions: [{ version: "reminder-policy/1", status: "ACTIVE", introduced: "2026-09 (Phase 12)", notes: "Cooldown, cap, quiet hours, consent" }],
    defaults: { active: "reminder-policy/1", shadow: null },
    card: {
      purpose: "Decide whether a reminder may be sent now. The only gate for manual and automated reminders.",
      scope: "One shop and customer.",
      inputs: ["notification history, consent, shop policy, local time"],
      outputs: ["allowed / blocked with reason, suggested time"],
      limitations: ["Does not optimise for engagement by design"],
      knownBiases: ["None identified"],
      dataPeriod: "30 days",
      evaluation: "Unit tests (pure decision)",
      audience: "merchant",
      highImpact: false,
    },
  },
  {
    id: "insights",
    type: "rules",
    owner: "platform_owner",
    versions: [{ version: "insights/1", status: "ACTIVE", introduced: "2026-09 (Phase 12)", notes: "Deterministic facts, prioritised" }],
    defaults: { active: "insights/1", shadow: null },
    card: {
      purpose: "The few facts worth the merchant's attention today.",
      scope: "One shop.",
      inputs: ["disputes, sync, anomalies, overdue (shop rule), failed messages, activity trend"],
      outputs: ["insight kind + exact facts + link"],
      limitations: ["Facts only; no prediction"],
      knownBiases: ["None identified"],
      dataPeriod: "1–7 days",
      evaluation: "Unit tests",
      audience: "merchant",
      highImpact: false,
    },
  },
  {
    id: "revenue-forecast",
    type: "statistical",
    owner: "platform_owner",
    versions: [{ version: "forecast-ols/1", status: "ACTIVE", introduced: "2026-09 (Phase 12)", notes: "OLS trend on ≥ 3 months of subscription revenue" }],
    defaults: { active: "forecast-ols/1", shadow: null },
    card: {
      purpose: "Indicative next-month platform revenue for planning.",
      scope: "Admin only.",
      inputs: ["monthly subscription revenue"],
      outputs: ["next-month value or INSUFFICIENT_DATA"],
      limitations: ["Accuracy NOT MEASURED: no billing history"],
      knownBiases: ["n/a"],
      dataPeriod: "≥ 3 months",
      evaluation: "Exactness on synthetic data",
      audience: "admin",
      highImpact: false,
    },
  },
];

export function getModel(id: string): RegisteredModel {
  const m = REGISTRY.find((x) => x.id === id);
  if (!m) throw new AppError("NOT_FOUND", { model: id });
  return m;
}

function versionOf(m: RegisteredModel, v: string): ModelVersion {
  const x = m.versions.find((y) => y.version === v);
  if (!x) throw new AppError("VALIDATION", { fields: { version: "not_registered" } });
  return x;
}

const SERVES: ReadonlySet<Lifecycle> = new Set(["ACTIVE", "DEPRECATED"]);
const SHADOWS: ReadonlySet<Lifecycle> = new Set(["EXPERIMENTAL", "VALIDATING", "SHADOW", "ACTIVE", "DEPRECATED"]);

export interface Deployment {
  modelId: string;
  active: string | null;
  shadow: string | null;
}

/** Current deployment (database state, else the registry defaults). Cheap: one primary-key read. */
export async function deployment(db: Executor, modelId: string): Promise<Deployment> {
  const m = getModel(modelId);
  const [row] = await db.select().from(modelDeployments).where(eq(modelDeployments.modelId, modelId)).limit(1);
  return row ? { modelId, active: row.activeVersion, shadow: row.shadowVersion } : { modelId, active: m.defaults.active, shadow: m.defaults.shadow };
}

/** Registry + deployment state, for the admin screen. */
export async function listModels(db: Executor, actor: Actor) {
  requireAdminPermission(actor, "intelligence.view");
  const rows = await db.select().from(modelDeployments);
  const events = await db.select().from(modelDeploymentEvents).orderBy(desc(modelDeploymentEvents.createdAt)).limit(50);
  return REGISTRY.map((m) => {
    const r = rows.find((x) => x.modelId === m.id);
    return {
      ...m,
      deployment: r ? { active: r.activeVersion, shadow: r.shadowVersion, updatedAt: r.updatedAt, reason: r.reason } : { active: m.defaults.active, shadow: m.defaults.shadow, updatedAt: null, reason: "registry default" },
      history: events.filter((e) => e.modelId === m.id).slice(0, 10),
    };
  });
}

/**
 * Change which version serves users and which runs in shadow. Refuses a
 * version that is not registered, an EXPERIMENTAL/VALIDATING/SHADOW version as
 * active, and a RETIRED version anywhere. Every change keeps the previous
 * state in the event log, which is what `rollback` restores.
 */
export async function setDeployment(db: Db, actor: Actor, modelId: string, input: { active?: string | null; shadow?: string | null; reason: string }, action: "deploy" | "shadow" | "retire" = "deploy") {
  await authorizeAdmin(db, actor, "intelligence.manage", { entityType: "model", entityId: modelId });
  const m = getModel(modelId);
  if (!input.reason || input.reason.trim().length < 10) throw new AppError("VALIDATION", { fields: { reason: "required_min_10" } });
  if (input.active) {
    const v = versionOf(m, input.active);
    if (!SERVES.has(v.status)) throw new AppError("VALIDATION", { fields: { active: `status_${v.status.toLowerCase()}_cannot_serve` } });
  }
  if (input.shadow) {
    const v = versionOf(m, input.shadow);
    if (!SHADOWS.has(v.status)) throw new AppError("VALIDATION", { fields: { shadow: "retired" } });
  }
  return db.transaction(async (tx) => {
    const cur = await deployment(tx, modelId);
    const next = { active: input.active === undefined ? cur.active : input.active, shadow: input.shadow === undefined ? cur.shadow : input.shadow };
    if (next.active && next.active === next.shadow) throw new AppError("VALIDATION", { fields: { shadow: "same_as_active" } });
    await tx
      .insert(modelDeployments)
      .values({ modelId, activeVersion: next.active, shadowVersion: next.shadow, updatedBy: actor.userId, reason: input.reason.trim(), updatedAt: new Date() })
      .onConflictDoUpdate({ target: modelDeployments.modelId, set: { activeVersion: next.active, shadowVersion: next.shadow, updatedBy: actor.userId, reason: input.reason.trim(), updatedAt: new Date() } });
    await tx.insert(modelDeploymentEvents).values({ modelId, fromActive: cur.active, toActive: next.active, fromShadow: cur.shadow, toShadow: next.shadow, action, actorId: actor.userId, reason: input.reason.trim(), requestId: actor.requestId });
    await writeAudit(tx, { shopId: null, actorUserId: actor.userId, action: "intelligence.model_deployment_changed", entityType: "model", entityId: modelId, requestId: actor.requestId, metadata: { action, from: cur, to: next, reason: input.reason.trim() } });
    return { modelId, ...next };
  });
}

/** Restores the deployment that preceded the last change (active and shadow). */
export async function rollback(db: Db, actor: Actor, modelId: string, reason: string) {
  await authorizeAdmin(db, actor, "intelligence.manage", { entityType: "model", entityId: modelId });
  getModel(modelId);
  const [last] = await db.select().from(modelDeploymentEvents).where(eq(modelDeploymentEvents.modelId, modelId)).orderBy(desc(modelDeploymentEvents.createdAt)).limit(1);
  if (!last) throw new AppError("CONFLICT", { reason: "nothing_to_roll_back" });
  return db.transaction(async (tx) => {
    const cur = await deployment(tx, modelId);
    const next = { active: last.fromActive, shadow: last.fromShadow };
    await tx
      .insert(modelDeployments)
      .values({ modelId, activeVersion: next.active, shadowVersion: next.shadow, updatedBy: actor.userId, reason: reason.trim(), updatedAt: new Date() })
      .onConflictDoUpdate({ target: modelDeployments.modelId, set: { activeVersion: next.active, shadowVersion: next.shadow, updatedBy: actor.userId, reason: reason.trim(), updatedAt: new Date() } });
    await tx.insert(modelDeploymentEvents).values({ modelId, fromActive: cur.active, toActive: next.active, fromShadow: cur.shadow, toShadow: next.shadow, action: "rollback", actorId: actor.userId, reason: reason.trim(), requestId: actor.requestId });
    await writeAudit(tx, { shopId: null, actorUserId: actor.userId, action: "intelligence.model_deployment_changed", entityType: "model", entityId: modelId, requestId: actor.requestId, metadata: { action: "rollback", from: cur, to: next, reason: reason.trim() } });
    return { modelId, ...next };
  });
}

/** The prompt text a registered prompt version stands for (for the hash test and the admin screen). */
export function promptText(version: string): string | null {
  return version === CLASSIFIER_PROMPT_VERSION ? CLASSIFIER_SYSTEM : null;
}
