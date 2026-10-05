import "server-only";
import { and, desc, eq, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { merchants, pilotCohortMemberships, pilotCohorts, shops, users } from "../db/schema";
import { AppError } from "../errors";
import type { Actor } from "../auth/context";
import { adminAudit, authorizeAdmin, requireAdminPermission } from "./core";

export const COHORT_STATUSES = ["invited", "onboarding", "active", "paused", "completed", "exited"] as const;
export type CohortStatus = (typeof COHORT_STATUSES)[number];

export interface CreateCohortInput {
  name: string;
  code: string;
  status?: CohortStatus;
  environment?: string;
  startDate?: string | null;
  endDate?: string | null;
  rolloutPercentage?: number;
  enabledFeatures?: string[];
  assignedSupportOwner?: string | null;
  notes?: string | null;
}

export interface UpdateCohortInput {
  name?: string;
  status?: CohortStatus;
  environment?: string;
  startDate?: string | null;
  endDate?: string | null;
  rolloutPercentage?: number;
  enabledFeatures?: string[];
  assignedSupportOwner?: string | null;
  notes?: string | null;
  reason: string;
}

export async function listCohorts(db: Db, actor: Actor) {
  requireAdminPermission(actor, "configuration.view");
  const rows = await db
    .select({
      id: pilotCohorts.id,
      name: pilotCohorts.name,
      code: pilotCohorts.code,
      status: pilotCohorts.status,
      environment: pilotCohorts.environment,
      startDate: pilotCohorts.startDate,
      endDate: pilotCohorts.endDate,
      rolloutPercentage: pilotCohorts.rolloutPercentage,
      enabledFeatures: pilotCohorts.enabledFeatures,
      assignedSupportOwner: pilotCohorts.assignedSupportOwner,
      supportOwnerPhone: users.phone,
      notes: pilotCohorts.notes,
      createdAt: pilotCohorts.createdAt,
      updatedAt: pilotCohorts.updatedAt,
      memberCount: sql<number>`(select count(*)::int from pilot_cohort_memberships where cohort_id = ${pilotCohorts.id})`,
    })
    .from(pilotCohorts)
    .leftJoin(users, eq(users.id, pilotCohorts.assignedSupportOwner))
    .orderBy(desc(pilotCohorts.createdAt));
  return rows;
}

export async function getCohort(db: Db, actor: Actor, id: string) {
  requireAdminPermission(actor, "configuration.view");
  const [row] = await db
    .select({
      id: pilotCohorts.id,
      name: pilotCohorts.name,
      code: pilotCohorts.code,
      status: pilotCohorts.status,
      environment: pilotCohorts.environment,
      startDate: pilotCohorts.startDate,
      endDate: pilotCohorts.endDate,
      rolloutPercentage: pilotCohorts.rolloutPercentage,
      enabledFeatures: pilotCohorts.enabledFeatures,
      assignedSupportOwner: pilotCohorts.assignedSupportOwner,
      notes: pilotCohorts.notes,
      createdAt: pilotCohorts.createdAt,
      updatedAt: pilotCohorts.updatedAt,
    })
    .from(pilotCohorts)
    .where(eq(pilotCohorts.id, id))
    .limit(1);

  if (!row) throw new AppError("NOT_FOUND");

  const members = await db
    .select({
      id: pilotCohortMemberships.id,
      merchantId: pilotCohortMemberships.merchantId,
      shopId: pilotCohortMemberships.shopId,
      shopName: shops.name,
      merchantBusinessName: merchants.businessName,
      status: pilotCohortMemberships.status,
      createdAt: pilotCohortMemberships.createdAt,
    })
    .from(pilotCohortMemberships)
    .innerJoin(shops, eq(shops.id, pilotCohortMemberships.shopId))
    .innerJoin(merchants, eq(merchants.id, pilotCohortMemberships.merchantId))
    .where(eq(pilotCohortMemberships.cohortId, id))
    .orderBy(desc(pilotCohortMemberships.createdAt));

  return { ...row, members };
}

export async function createCohort(db: Db, actor: Actor, input: CreateCohortInput) {
  const admin = await authorizeAdmin(db, actor, "flags.update");
  const code = input.code.trim().toUpperCase();
  if (!code || !input.name.trim()) {
    throw new AppError("VALIDATION", { fields: { name: "required", code: "required" } });
  }

  const [existing] = await db.select({ id: pilotCohorts.id }).from(pilotCohorts).where(eq(pilotCohorts.code, code)).limit(1);
  if (existing) throw new AppError("CONFLICT", { reason: "cohort_code_exists" });

  const [row] = await db
    .insert(pilotCohorts)
    .values({
      name: input.name.trim(),
      code,
      status: input.status ?? "invited",
      environment: input.environment ?? "pilot",
      startDate: input.startDate ? new Date(input.startDate) : null,
      endDate: input.endDate ? new Date(input.endDate) : null,
      rolloutPercentage: Math.max(0, Math.min(100, input.rolloutPercentage ?? 100)),
      enabledFeatures: input.enabledFeatures ?? [],
      assignedSupportOwner: input.assignedSupportOwner ?? null,
      notes: input.notes?.trim() ?? null,
    })
    .returning();

  await adminAudit(db, admin, {
    action: "admin.cohort_created",
    permission: "flags.update",
    entityType: "pilot_cohort",
    entityId: row!.id,
    metadata: { name: row!.name, code: row!.code, environment: row!.environment },
  });

  return row!;
}

export async function updateCohort(db: Db, actor: Actor, id: string, input: UpdateCohortInput) {
  const admin = await authorizeAdmin(db, actor, "flags.update");
  const [existing] = await db.select().from(pilotCohorts).where(eq(pilotCohorts.id, id)).limit(1);
  if (!existing) throw new AppError("NOT_FOUND");

  const [updated] = await db
    .update(pilotCohorts)
    .set({
      ...(input.name ? { name: input.name.trim() } : {}),
      ...(input.status ? { status: input.status } : {}),
      ...(input.environment ? { environment: input.environment } : {}),
      ...(input.startDate !== undefined ? { startDate: input.startDate ? new Date(input.startDate) : null } : {}),
      ...(input.endDate !== undefined ? { endDate: input.endDate ? new Date(input.endDate) : null } : {}),
      ...(input.rolloutPercentage !== undefined ? { rolloutPercentage: Math.max(0, Math.min(100, input.rolloutPercentage)) } : {}),
      ...(input.enabledFeatures ? { enabledFeatures: input.enabledFeatures } : {}),
      ...(input.assignedSupportOwner !== undefined ? { assignedSupportOwner: input.assignedSupportOwner } : {}),
      ...(input.notes !== undefined ? { notes: input.notes } : {}),
      updatedAt: new Date(),
    })
    .where(eq(pilotCohorts.id, id))
    .returning();

  await adminAudit(db, admin, {
    action: "admin.cohort_updated",
    permission: "flags.update",
    entityType: "pilot_cohort",
    entityId: id,
    reason: input.reason,
    metadata: { from: existing.status, to: updated!.status },
  });

  return updated!;
}

export async function addCohortMember(db: Db, actor: Actor, cohortId: string, input: { merchantId: string; shopId: string }) {
  const admin = await authorizeAdmin(db, actor, "flags.update");
  const [cohort] = await db.select({ id: pilotCohorts.id }).from(pilotCohorts).where(eq(pilotCohorts.id, cohortId)).limit(1);
  if (!cohort) throw new AppError("NOT_FOUND", { reason: "cohort_not_found" });

  const [shop] = await db.select({ id: shops.id, merchantId: shops.merchantId }).from(shops).where(eq(shops.id, input.shopId)).limit(1);
  if (!shop) throw new AppError("NOT_FOUND", { reason: "shop_not_found" });
  if (shop.merchantId !== input.merchantId) throw new AppError("VALIDATION", { reason: "shop_merchant_mismatch" });

  const [existing] = await db
    .select()
    .from(pilotCohortMemberships)
    .where(and(eq(pilotCohortMemberships.cohortId, cohortId), eq(pilotCohortMemberships.shopId, input.shopId)))
    .limit(1);

  if (existing) return existing;

  const [membership] = await db
    .insert(pilotCohortMemberships)
    .values({
      cohortId,
      merchantId: input.merchantId,
      shopId: input.shopId,
      addedBy: admin.userId,
    })
    .returning();

  await adminAudit(db, admin, {
    action: "admin.cohort_member_added",
    permission: "flags.update",
    entityType: "pilot_cohort",
    entityId: cohortId,
    shopId: input.shopId,
    metadata: { merchantId: input.merchantId, shopId: input.shopId },
  });

  return membership!;
}

export async function removeCohortMember(db: Db, actor: Actor, cohortId: string, shopId: string) {
  const admin = await authorizeAdmin(db, actor, "flags.update");
  await db
    .delete(pilotCohortMemberships)
    .where(and(eq(pilotCohortMemberships.cohortId, cohortId), eq(pilotCohortMemberships.shopId, shopId)));

  await adminAudit(db, admin, {
    action: "admin.cohort_member_removed",
    permission: "flags.update",
    entityType: "pilot_cohort",
    entityId: cohortId,
    shopId,
    metadata: { shopId },
  });

  return { success: true };
}
