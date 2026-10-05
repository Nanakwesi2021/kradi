import "server-only";
import { and, eq } from "drizzle-orm";
import type { Db } from "../db/client";
import { experimentAllocations, productExperiments } from "../db/schema";
import { AppError } from "../errors";
import type { Actor } from "../auth/context";
import { requireAdminPermission } from "../admin/core";
import { writeAudit } from "../domain/audit";

export interface ExperimentVariant {
  key: string;
  weight: number; // percentage integer (e.g. 50)
}

/**
 * Strictly safe domains for product experimentation (§30, §31, §61).
 * INVARIANT: No experiments allowed on ledger rules, transaction amounts, credit limits, or authorization.
 */
export const SAFE_EXPERIMENT_DOMAINS = [
  "onboarding_copy",
  "cta_placement",
  "educational_content",
  "pricing_presentation",
  "non_critical_ui",
] as const;

export type SafeExperimentDomain = (typeof SAFE_EXPERIMENT_DOMAINS)[number];

/**
 * Deterministic hash-based variant allocation using DJB2 algorithm (§30).
 */
export function calculateDeterministicVariant(
  experimentKey: string,
  entityId: string,
  variants: ExperimentVariant[],
): string {
  if (variants.length === 0) return "control";
  if (variants.length === 1) return variants[0]!.key;

  const input = `${experimentKey}:${entityId}`;
  let hash = 5381;
  for (let i = 0; i < input.length; i++) {
    hash = (hash * 33) ^ input.charCodeAt(i);
  }
  const bucket = Math.abs(hash) % 100;

  let cumulative = 0;
  for (const v of variants) {
    cumulative += v.weight;
    if (bucket < cumulative) {
      return v.key;
    }
  }

  return variants[0]!.key;
}

/**
 * Creates a safe experiment with non-financial invariant enforcement (§30, §31).
 */
export async function createExperiment(
  db: Db,
  params: {
    name: string;
    domain: SafeExperimentDomain | string;
    variants: ExperimentVariant[];
    description?: string;
    targetAudience?: Record<string, unknown>;
    actorAdminId?: string;
  },
) {
  if (!SAFE_EXPERIMENT_DOMAINS.includes(params.domain as SafeExperimentDomain)) {
    throw new AppError("VALIDATION", {
      message: `Experimentation domain '${params.domain}' violates safety invariant (§30, §31). Only non-financial UI/content experiments are permitted.`,
    });
  }

  const key = params.name.toLowerCase().replace(/[^a-z0-9_-]/g, "_");

  const [experiment] = await db
    .insert(productExperiments)
    .values({
      key,
      name: params.name,
      description: params.description,
      variants: params.variants,
      targetAudience: { domain: params.domain, ...params.targetAudience },
      status: "running",
      startsAt: new Date(),
    })
    .returning();

  await writeAudit(db, {
    shopId: null,
    actorUserId: params.actorAdminId ?? "00000000-0000-0000-0000-000000000000",
    action: "growth.experiment_created",
    entityType: "product_experiment",
    entityId: experiment!.id,
    metadata: { key, name: params.name, domain: params.domain },
  });

  return {
    ...experiment!,
    status: "ACTIVE",
  };
}

/**
 * Allocates or retrieves deterministic variant allocation (§30).
 */
export async function allocateExperimentVariant(
  db: Db,
  experimentIdOrKey: string,
  entityId: string,
  entityType = "merchant",
) {
  // Resolve experiment
  const [experiment] = await db
    .select()
    .from(productExperiments)
    .where(
      eq(productExperiments.id, experimentIdOrKey),
    );

  const exp = experiment ?? (
    await db
      .select()
      .from(productExperiments)
      .where(eq(productExperiments.key, experimentIdOrKey))
  )[0];

  if (!exp) {
    return { variantKey: "control" };
  }

  const experimentKey = exp.key;

  // Check existing allocation
  const [existing] = await db
    .select()
    .from(experimentAllocations)
    .where(
      and(
        eq(experimentAllocations.experimentKey, experimentKey),
        eq(experimentAllocations.entityId, entityId),
      ),
    );

  if (existing) {
    return { variantKey: existing.assignedVariant };
  }

  const variants = (exp.variants as ExperimentVariant[]) ?? [{ key: "control", weight: 100 }];
  const assigned = calculateDeterministicVariant(experimentKey, entityId, variants);

  await db
    .insert(experimentAllocations)
    .values({
      experimentKey,
      entityType,
      entityId,
      assignedVariant: assigned,
    })
    .onConflictDoNothing();

  return { variantKey: assigned };
}

export const getAssignedVariant = allocateExperimentVariant;

export async function createProductExperiment(
  db: Db,
  actor: Actor,
  input: {
    key: string;
    name: string;
    description?: string;
    variants: ExperimentVariant[];
    targetAudience?: Record<string, unknown>;
  },
) {
  requireAdminPermission(actor, "flags.update");

  return createExperiment(db, {
    name: input.name,
    domain: (input.targetAudience?.domain as string) || "non_critical_ui",
    variants: input.variants,
    description: input.description,
    targetAudience: input.targetAudience,
    actorAdminId: actor.userId,
  });
}
