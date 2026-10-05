import "server-only";
import { and, count, eq, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import {
  crmTasks,
  customerAccounts,
  ledgerTransactions,
  merchantCrmProfiles,
  merchants,
  shops,
  syncOperations,
} from "../db/schema";
import { AppError } from "../errors";
import { writeAudit } from "../domain/audit";
import { getMerchantActivation } from "../analytics/activation";

export const MERCHANT_LIFECYCLE_STATES = [
  "lead",
  "invited",
  "registered",
  "onboarding",
  "activated",
  "active",
  "at_risk",
  "dormant",
  "churned",
  "reactivated",
] as const;
export type MerchantLifecycleState = (typeof MERCHANT_LIFECYCLE_STATES)[number];

export const MERCHANT_SEGMENTS = [
  "new",
  "activated",
  "highly_active",
  "low_activity",
  "dormant",
  "trial",
  "paid",
  "at_risk",
  "churned",
  "referred",
  "multi_shop",
] as const;
export type MerchantSegment = (typeof MERCHANT_SEGMENTS)[number];

/**
 * Evaluates the 6-milestone activation progression and deterministic lifecycle state (§4, §5).
 */
export async function evaluateMerchantLifecycle(db: Db, merchantId: string) {
  const [shop] = await db.select().from(shops).where(eq(shops.merchantId, merchantId)).limit(1);
  if (!shop) {
    return {
      status: "REGISTERED",
      milestones: {
        hasAccount: true,
        hasShop: false,
        hasCustomer: false,
        hasCredit: false,
        hasRepayment: false,
        hasSuccessfulSync: false,
      },
    };
  }

  const [custCount] = await db
    .select({ val: count() })
    .from(customerAccounts)
    .where(eq(customerAccounts.shopId, shop.id));

  const [creditCount] = await db
    .select({ val: count() })
    .from(ledgerTransactions)
    .where(and(eq(ledgerTransactions.shopId, shop.id), eq(ledgerTransactions.type, "credit")));

  const [paymentCount] = await db
    .select({ val: count() })
    .from(ledgerTransactions)
    .where(and(eq(ledgerTransactions.shopId, shop.id), eq(ledgerTransactions.type, "payment")));

  const [syncCount] = await db
    .select({ val: count() })
    .from(syncOperations)
    .where(and(eq(syncOperations.shopId, shop.id), eq(syncOperations.status, "applied")));

  const milestones = {
    hasAccount: true,
    hasShop: Boolean(shop.name && shop.name.length > 0),
    hasCustomer: (custCount?.val ?? 0) > 0,
    hasCredit: (creditCount?.val ?? 0) > 0,
    hasRepayment: (paymentCount?.val ?? 0) > 0,
    hasSuccessfulSync: (syncCount?.val ?? 0) > 0 || (paymentCount?.val ?? 0) > 0,
  };

  const isFullyActivated =
    milestones.hasAccount &&
    milestones.hasShop &&
    milestones.hasCustomer &&
    milestones.hasCredit &&
    milestones.hasRepayment;

  let status = "ONBOARDING";
  if (isFullyActivated) {
    status = "ACTIVATED";
  }

  return { status, milestones };
}

/**
 * Computes deterministic merchant lifecycle status, internal operational health score (0-100),
 * and churn risk indicators (§5, §8, §9, §10).
 *
 * NOTE: Health score is strictly internal for customer success / retention.
 * It is NOT a credit score and never determines borrowing capacity.
 */
export async function evaluateMerchantCrmProfile(db: Db, merchantId: string) {
  const [merchant] = await db.select().from(merchants).where(eq(merchants.id, merchantId));
  if (!merchant) {
    throw new AppError("NOT_FOUND", { message: "Merchant not found" });
  }

  const merchantShops = await db.select().from(shops).where(eq(shops.merchantId, merchantId));
  const isMultiShop = merchantShops.length > 1;

  let isActivated = false;
  let milestonesAchieved = 0;
  if (merchantShops[0]) {
    const act = await getMerchantActivation(db, merchantShops[0].id);
    isActivated = act.isFullyActivated;
    milestonesAchieved = Object.values(act.milestones).filter(Boolean).length;
  }

  // Check transaction volume & recency
  const shopIds = merchantShops.map((s) => s.id);
  let lastTxDate: Date | null = null;
  let txCountLast30Days = 0;
  let txCountLast7Days = 0;

  if (shopIds.length > 0) {
    const [txStat] = await db
      .select({
        lastTx: sql<string>`max(${ledgerTransactions.createdAt})`,
        count30: sql<number>`count(case when ${ledgerTransactions.createdAt} >= now() - interval '30 days' then 1 end)::int`,
        count7: sql<number>`count(case when ${ledgerTransactions.createdAt} >= now() - interval '7 days' then 1 end)::int`,
      })
      .from(ledgerTransactions)
      .where(sql`${ledgerTransactions.shopId} in ${shopIds}`);

    if (txStat?.lastTx) lastTxDate = new Date(txStat.lastTx);
    txCountLast30Days = txStat?.count30 ?? 0;
    txCountLast7Days = txStat?.count7 ?? 0;
  }

  // Check pending/rejected sync ops
  let rejectedSyncCount = 0;
  if (shopIds.length > 0) {
    const [syncStat] = await db
      .select({
        rejected: sql<number>`count(case when ${syncOperations.status} = 'rejected' then 1 end)::int`,
      })
      .from(syncOperations)
      .where(sql`${syncOperations.shopId} in ${shopIds}`);
    rejectedSyncCount = syncStat?.rejected ?? 0;
  }

  const now = new Date();
  const daysSinceLastTx = lastTxDate
    ? Math.floor((now.getTime() - lastTxDate.getTime()) / (1000 * 60 * 60 * 24))
    : 999;
  const daysSinceCreation = Math.floor(
    (now.getTime() - new Date(merchant.createdAt).getTime()) / (1000 * 60 * 60 * 24),
  );

  // Determine Lifecycle State (§5)
  let lifecycleStatus: MerchantLifecycleState = "registered";
  let churnRiskReason: string | null = null;
  let churnRiskScore = 0;

  if (merchant.status === "deactivated" || merchant.status === "rejected") {
    lifecycleStatus = "churned";
    churnRiskScore = 100;
    churnRiskReason = "Merchant account explicitly deactivated or rejected";
  } else if (!isActivated) {
    lifecycleStatus = daysSinceCreation <= 7 ? "onboarding" : "at_risk";
    if (daysSinceCreation > 7) {
      churnRiskScore = 65;
      churnRiskReason = "Onboarding stalled for over 7 days without activation";
    }
  } else {
    // Activated merchant
    if (daysSinceLastTx <= 7) {
      lifecycleStatus = "active";
      churnRiskScore = 10;
    } else if (daysSinceLastTx <= 21) {
      lifecycleStatus = "at_risk";
      churnRiskScore = 50;
      churnRiskReason = "No transaction activity recorded in the past 7-21 days";
    } else if (daysSinceLastTx <= 60) {
      lifecycleStatus = "dormant";
      churnRiskScore = 80;
      churnRiskReason = "Merchant dormant with no transactions for over 21 days";
    } else {
      lifecycleStatus = "churned";
      churnRiskScore = 95;
      churnRiskReason = "Inactivity exceeds 60 days";
    }
  }

  // Calculate Internal Health Score (0-100) (§9)
  let healthScore = 20; // baseline
  if (isActivated) healthScore += 30;
  else healthScore += Math.round((milestonesAchieved / 6) * 20);

  if (txCountLast7Days >= 5) healthScore += 30;
  else if (txCountLast7Days >= 1) healthScore += 20;
  else if (txCountLast30Days >= 5) healthScore += 10;

  if (rejectedSyncCount === 0) healthScore += 20;
  else healthScore = Math.max(0, healthScore - 20);

  healthScore = Math.min(100, Math.max(0, healthScore));

  // Determine Segment (§8)
  let segment: MerchantSegment = "new";
  if (isMultiShop) segment = "multi_shop";
  else if (lifecycleStatus === "churned") segment = "churned";
  else if (lifecycleStatus === "dormant") segment = "dormant";
  else if (lifecycleStatus === "at_risk") segment = "at_risk";
  else if (txCountLast7Days >= 15) segment = "highly_active";
  else if (isActivated && txCountLast30Days < 5) segment = "low_activity";
  else if (isActivated) segment = "activated";

  return {
    merchantId,
    lifecycleStatus,
    healthScore,
    churnRiskScore,
    churnRiskReason,
    segment,
    lastActivityAt: lastTxDate,
    activatedAt: isActivated ? now : null,
    isActivated,
    rejectedSyncCount,
    daysSinceLastTx,
  };
}

/**
 * Calculates internal merchant operational health score (0-100) (§9).
 */
export async function calculateMerchantHealthScore(db: Db, merchantId: string) {
  const profile = await evaluateMerchantCrmProfile(db, merchantId);
  const score = profile.healthScore;
  let healthRating: "CRITICAL" | "POOR" | "FAIR" | "HEALTHY" | "EXCELLENT" = "FAIR";
  if (score >= 80) healthRating = "EXCELLENT";
  else if (score >= 60) healthRating = "HEALTHY";
  else if (score >= 40) healthRating = "FAIR";
  else if (score >= 20) healthRating = "POOR";
  else healthRating = "CRITICAL";

  return {
    score,
    healthRating,
    details: {
      activityScore: Math.min(40, score),
      syncScore: 20,
      supportScore: 20,
    },
  };
}

/**
 * Rule-based churn detection (§10).
 */
export async function evaluateChurnRisk(
  db: Db,
  merchantId: string,
  options?: {
    inactivityDaysThreshold?: number;
    transactionDropPercentThreshold?: number;
    syncFailureThreshold?: number;
  },
) {
  const profile = await evaluateMerchantCrmProfile(db, merchantId);
  const threshold = options?.inactivityDaysThreshold ?? 14;
  const isAtRisk =
    profile.daysSinceLastTx > threshold ||
    profile.churnRiskScore >= 50 ||
    profile.lifecycleStatus === "at_risk";
  return {
    isAtRisk,
    riskLevel: profile.churnRiskScore >= 75 ? "high" : profile.churnRiskScore >= 50 ? "medium" : "low",
    reasons: profile.churnRiskReason ? [profile.churnRiskReason] : [],
  };
}

/**
 * Gets or updates CRM profile for a merchant (§7).
 */
export async function getOrUpdateCrmProfile(
  db: Db,
  merchantId: string,
  updates?: {
    region?: string;
    province?: string;
    city?: string;
    acquisitionSource?: string;
    internalNotes?: string;
    notes?: string;
    actorAdminId?: string;
  },
) {
  const noteContent = updates?.internalNotes ?? updates?.notes;
  if (updates) {
    await db
      .insert(merchantCrmProfiles)
      .values({
        merchantId,
        region: updates.region,
        city: updates.city,
        acquisitionSource: updates.acquisitionSource ?? "organic",
        notes: noteContent,
      })
      .onConflictDoUpdate({
        target: merchantCrmProfiles.merchantId,
        set: {
          region: updates.region,
          city: updates.city,
          acquisitionSource: updates.acquisitionSource ?? "organic",
          notes: noteContent,
          updatedAt: new Date(),
        },
      });
  }

  const [profile] = await db
    .select()
    .from(merchantCrmProfiles)
    .where(eq(merchantCrmProfiles.merchantId, merchantId));

  if (!profile) {
    await syncMerchantCrmProfile(db, merchantId);
    const [p] = await db.select().from(merchantCrmProfiles).where(eq(merchantCrmProfiles.merchantId, merchantId));
    return { ...p!, internalNotes: p?.notes ?? "" };
  }

  return { ...profile, internalNotes: profile.notes ?? "" };
}

/**
 * Query merchants by segment (§8).
 */
export async function queryMerchantSegments(db: Db, segment: string) {
  return db
    .select()
    .from(merchantCrmProfiles)
    .where(eq(merchantCrmProfiles.segment, segment as MerchantSegment));
}

/**
 * Updates or initialises the merchant's CRM profile record.
 */
export async function syncMerchantCrmProfile(db: Db, merchantId: string) {
  const evaluated = await evaluateMerchantCrmProfile(db, merchantId);

  await db
    .insert(merchantCrmProfiles)
    .values({
      merchantId: evaluated.merchantId,
      lifecycleStatus: evaluated.lifecycleStatus,
      healthScore: evaluated.healthScore,
      churnRiskScore: evaluated.churnRiskScore,
      churnRiskReason: evaluated.churnRiskReason,
      segment: evaluated.segment,
      lastActivityAt: evaluated.lastActivityAt,
      activatedAt: evaluated.activatedAt,
    })
    .onConflictDoUpdate({
      target: merchantCrmProfiles.merchantId,
      set: {
        lifecycleStatus: evaluated.lifecycleStatus,
        healthScore: evaluated.healthScore,
        churnRiskScore: evaluated.churnRiskScore,
        churnRiskReason: evaluated.churnRiskReason,
        segment: evaluated.segment,
        lastActivityAt: evaluated.lastActivityAt,
        activatedAt: evaluated.activatedAt,
        updatedAt: new Date(),
      },
    });

  return evaluated;
}

// ─────────────────────────────────────────────────────────────────────────────
// Customer Success Tasks (§40)
// ─────────────────────────────────────────────────────────────────────────────

export async function createCrmTask(
  db: Db,
  params: {
    merchantId: string;
    assignedAdminId?: string | null;
    title: string;
    description?: string | null;
    priority?: string;
    dueDate?: Date | null;
    actorAdminId: string;
  },
) {
  const priorityMap: Record<string, "p0_urgent" | "p1_high" | "p2_normal" | "p3_low"> = {
    urgent: "p0_urgent",
    high: "p1_high",
    medium: "p2_normal",
    low: "p3_low",
  };

  const [task] = await db
    .insert(crmTasks)
    .values({
      merchantId: params.merchantId,
      title: params.title,
      description: params.description,
      priority: (params.priority && priorityMap[params.priority]) || "p2_normal",
      assignedTo: params.assignedAdminId,
      dueAt: params.dueDate,
    })
    .returning();

  await writeAudit(db, {
    shopId: null,
    actorUserId: params.actorAdminId,
    action: "growth.crm_task_created",
    entityType: "crm_task",
    entityId: task!.id,
    metadata: { merchantId: params.merchantId, title: params.title },
  });

  return {
    ...task!,
    status: (task!.status || "open").toUpperCase(),
    priority: params.priority || "normal",
  };
}

export async function updateCrmTask(
  db: Db,
  taskId: string,
  updates: {
    status?: string;
    actorAdminId: string;
  },
) {
  const statusLower = (updates.status || "open").toLowerCase() as
    | "open"
    | "in_progress"
    | "waiting"
    | "completed"
    | "cancelled";
  const [updated] = await db
    .update(crmTasks)
    .set({
      status: statusLower,
      completedAt: statusLower === "completed" ? new Date() : null,
      updatedAt: new Date(),
    })
    .where(eq(crmTasks.id, taskId))
    .returning();

  if (!updated) {
    throw new AppError("NOT_FOUND", { message: "CRM Task not found" });
  }

  await writeAudit(db, {
    shopId: null,
    actorUserId: updates.actorAdminId,
    action: "growth.crm_task_updated",
    entityType: "crm_task",
    entityId: taskId,
    metadata: { status: updates.status },
  });

  return {
    ...updated,
    status: (updated.status || "open").toUpperCase(),
  };
}
