import "server-only";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { foldName } from "@/lib/search";
import type { Db } from "../db/client";
import {
  marketplaceProviders,
  marketplaceProviderVerifications,
  type ProviderStatus,
} from "../db/schema";
import { AppError, isUniqueViolation } from "../errors";
import { newReference } from "../secret";
import type { MerchantContext } from "../auth/context";
import type { AdminActor } from "../admin/core";

export const PROVIDER_TRANSITIONS: Record<
  ProviderStatus,
  readonly ProviderStatus[]
> = {
  applied: ["under_review", "verified", "revoked"],
  under_review: ["verified", "suspended", "revoked"],
  verified: ["active", "suspended", "revoked"],
  active: ["suspended", "revoked"],
  suspended: ["active", "under_review", "revoked"],
  revoked: [],
};

export interface ApplyProviderInput {
  name: string;
  categoryCodes: string[];
  businessRegistration?: string | null;
  ice?: string | null;
  phone: string;
  email: string;
  supportEmail?: string | null;
  operatingRegions?: string[];
  description?: string | null;
}

export async function applyAsProvider(
  db: Db,
  ctx: MerchantContext,
  input: ApplyProviderInput
) {
  const reference = newReference("MP-PRV");
  const slug =
    foldName(input.name)
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/(^-|-$)/g, "") +
    "-" +
    reference.slice(-4).toLowerCase();

  try {
    const [provider] = await db
      .insert(marketplaceProviders)
      .values({
        merchantId: ctx.shop.merchantId,
        name: input.name,
        nameSearch: foldName(input.name),
        slug,
        description: input.description ?? null,
        categoryCodes: input.categoryCodes,
        businessRegistration: input.businessRegistration ?? null,
        ice: input.ice ?? null,
        phone: input.phone,
        email: input.email,
        supportEmail: input.supportEmail ?? null,
        operatingRegions: input.operatingRegions ?? ["all_morocco"],
        status: "applied",
        verificationTier: "basic",
        createdBy: ctx.userId,
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      .returning();

    if (!provider) {
      throw new AppError("INTERNAL", { reason: "Failed to create provider application" });
    }

    await db.insert(marketplaceProviderVerifications).values({
      providerId: provider.id,
      fromStatus: "applied",
      toStatus: "applied",
      actorUserId: ctx.userId,
      tier: "basic",
      documentsVerified: [],
      notes: "Provider application submitted by merchant.",
      createdAt: new Date(),
    });

    return provider;
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new AppError("CONFLICT", { reason: "Provider application already exists." });
    }
    throw err;
  }
}

export async function getProviderByMerchant(db: Db, merchantId: string) {
  const [provider] = await db
    .select()
    .from(marketplaceProviders)
    .where(eq(marketplaceProviders.merchantId, merchantId))
    .limit(1);
  return provider ?? null;
}

export async function getProviderById(db: Db, id: string) {
  const [provider] = await db
    .select()
    .from(marketplaceProviders)
    .where(eq(marketplaceProviders.id, id))
    .limit(1);
  return provider ?? null;
}

export async function getProviderPublic(db: Db, idOrSlug: string) {
  const [provider] = await db
    .select({
      id: marketplaceProviders.id,
      slug: marketplaceProviders.slug,
      name: marketplaceProviders.name,
      description: marketplaceProviders.description,
      logoUrl: marketplaceProviders.logoUrl,
      categoryCodes: marketplaceProviders.categoryCodes,
      operatingRegions: marketplaceProviders.operatingRegions,
      status: marketplaceProviders.status,
      verificationTier: marketplaceProviders.verificationTier,
      isVerified: sql<boolean>`${marketplaceProviders.status} in ('verified', 'active') and ${marketplaceProviders.verificationTier} in ('standard', 'certified')`,
      verifiedAt: marketplaceProviders.verifiedAt,
      ratingAvg: marketplaceProviders.ratingAvg,
      ratingCount: marketplaceProviders.ratingCount,
      orderCount: marketplaceProviders.orderCount,
      phone: marketplaceProviders.phone,
      email: marketplaceProviders.email,
    })
    .from(marketplaceProviders)
    .where(
      and(
        sql`(${marketplaceProviders.id} = ${idOrSlug} or ${marketplaceProviders.slug} = ${idOrSlug})`,
        inArray(marketplaceProviders.status, ["verified", "active"])
      )
    )
    .limit(1);

  if (!provider) {
    throw new AppError("NOT_FOUND", { reason: "Provider not found or not active." });
  }
  return provider;
}

export interface TransitionProviderInput {
  providerId: string;
  toStatus: ProviderStatus;
  tier?: "basic" | "standard" | "certified";
  notes: string;
  documentsVerified?: string[];
}

export async function transitionProviderStatus(
  db: Db,
  adminCtx: AdminActor,
  input: TransitionProviderInput
) {
  const current = await getProviderById(db, input.providerId);
  if (!current) {
    throw new AppError("NOT_FOUND", { reason: "Provider not found" });
  }

  const allowed = PROVIDER_TRANSITIONS[current.status];
  if (!allowed.includes(input.toStatus)) {
    throw new AppError("INVALID_STATE", {
      reason: `Cannot transition provider from ${current.status} to ${input.toStatus}. Allowed: ${allowed.join(", ")}`,
    });
  }

  const now = new Date();
  const newTier = input.tier ?? current.verificationTier;
  const isVerifiedState = input.toStatus === "verified" || input.toStatus === "active";

  const [updated] = await db
    .update(marketplaceProviders)
    .set({
      status: input.toStatus,
      verificationTier: newTier,
      verifiedAt: isVerifiedState && !current.verifiedAt ? now : current.verifiedAt,
      verifiedBy: isVerifiedState && !current.verifiedBy ? adminCtx.userId : current.verifiedBy,
      updatedAt: now,
    })
    .where(eq(marketplaceProviders.id, current.id))
    .returning();

  await db.insert(marketplaceProviderVerifications).values({
    providerId: current.id,
    fromStatus: current.status,
    toStatus: input.toStatus,
    actorUserId: adminCtx.userId,
    tier: newTier,
    documentsVerified: input.documentsVerified ?? [],
    notes: input.notes,
    createdAt: now,
  });

  if (!updated) {
    throw new AppError("INTERNAL", { reason: "Failed to update provider status" });
  }

  return updated;
}

export async function listProvidersForAdmin(
  db: Db,
  opts?: {
    status?: ProviderStatus;
    limit?: number;
    offset?: number;
  }
) {
  const conditions = [];
  if (opts?.status) {
    conditions.push(eq(marketplaceProviders.status, opts.status));
  }

  return await db
    .select()
    .from(marketplaceProviders)
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(desc(marketplaceProviders.createdAt))
    .limit(opts?.limit ?? 50)
    .offset(opts?.offset ?? 0);
}
