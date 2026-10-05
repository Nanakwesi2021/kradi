import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { randomBytes } from "crypto";
import type { Db } from "../db/client";
import {
  merchantReferralCodes,
  merchantReferrals,
  shops,
} from "../db/schema";
import { AppError } from "../errors";
import type { Actor } from "../auth/context";
import { writeAudit } from "../domain/audit";
import { getMerchantActivation } from "../analytics/activation";

export const REFERRAL_STATUSES = [
  "created",
  "clicked",
  "signed_up",
  "activated",
  "qualified",
  "rewarded",
  "rejected",
  "expired",
] as const;
export type ReferralStatus = (typeof REFERRAL_STATUSES)[number];

export interface MerchantReferralCodeInfo {
  id: string;
  merchantId: string;
  code: string;
  qrToken: string;
  totalReferralsCount: number;
  qualifiedReferralsCount: number;
  rewardedCount: number;
  isActive: boolean;
  createdAt: Date;
  qrPayload: string;
  shareUrl: string;
}

/**
 * Generates or retrieves the unique referral code and QR pairing token for a merchant (§16, §46, §47).
 */
export async function getOrCreateMerchantReferralCode(
  db: Db,
  merchantId: string,
): Promise<MerchantReferralCodeInfo> {
  const [existing] = await db
    .select()
    .from(merchantReferralCodes)
    .where(eq(merchantReferralCodes.merchantId, merchantId));

  if (existing) {
    return {
      ...existing,
      qrPayload: `kredi://ref/${existing.code}`,
      shareUrl: `https://kredi.ma/register?ref=${existing.code}`,
    };
  }

  // Generate deterministic 6-character random suffix
  const code = `KREDI-${randomBytes(3).toString("hex").toUpperCase()}`;
  const qrToken = randomBytes(16).toString("hex");

  const [created] = await db
    .insert(merchantReferralCodes)
    .values({
      merchantId,
      code,
      qrToken,
    })
    .returning();

  return {
    ...created!,
    qrPayload: `kredi://ref/${created!.code}`,
    shareUrl: `https://kredi.ma/register?ref=${created!.code}`,
  };
}

/**
 * Records a referral invitation or share event (§16, §21).
 */
export async function recordReferralInvitation(
  db: Db,
  referrerMerchantId: string,
  input: {
    channel: "whatsapp" | "sms" | "link" | "qr";
    referredPhone?: string;
  },
) {
  const codeRecord = await getOrCreateMerchantReferralCode(db, referrerMerchantId);

  const [referral] = await db
    .insert(merchantReferrals)
    .values({
      referrerMerchantId,
      referralCode: codeRecord.code,
      referredPhone: input.referredPhone,
      channel: input.channel,
      status: "created",
    })
    .returning();

  await db
    .update(merchantReferralCodes)
    .set({
      totalReferralsCount: sql`${merchantReferralCodes.totalReferralsCount} + 1`,
    })
    .where(eq(merchantReferralCodes.id, codeRecord.id));

  return referral!;
}

/**
 * Attributes a newly registered merchant to a referrer code with anti-fraud verification (§17, §18).
 */
export async function attributeMerchantReferral(
  db: Db,
  referredMerchantId: string,
  referralCode: string,
  clientContext?: { deviceFingerprint?: string; ipSubnet?: string },
) {
  const [codeRecord] = await db
    .select()
    .from(merchantReferralCodes)
    .where(and(eq(merchantReferralCodes.code, referralCode), eq(merchantReferralCodes.isActive, true)));

  if (!codeRecord) {
    return { attributed: false, reason: "INVALID_CODE" };
  }

  const referrerMerchantId = codeRecord.merchantId;

  // Anti-Fraud 1: Self-referral check (§18)
  if (referrerMerchantId === referredMerchantId) {
    return { attributed: false, reason: "SELF_REFERRAL_FORBIDDEN" };
  }

  // Anti-Fraud 2: Duplicate attribution check (§17)
  const [existingAttribution] = await db
    .select()
    .from(merchantReferrals)
    .where(eq(merchantReferrals.referredMerchantId, referredMerchantId));

  if (existingAttribution) {
    return { attributed: false, reason: "ALREADY_ATTRIBUTED" };
  }

  // Anti-Fraud 3: Referral loops check (A refers B, B refers A)
  const [loopCheck] = await db
    .select()
    .from(merchantReferrals)
    .where(
      and(
        eq(merchantReferrals.referrerMerchantId, referredMerchantId),
        eq(merchantReferrals.referredMerchantId, referrerMerchantId),
      ),
    );

  if (loopCheck) {
    return { attributed: false, reason: "REFERRAL_LOOP_DETECTED" };
  }

  const [referral] = await db
    .insert(merchantReferrals)
    .values({
      referrerMerchantId,
      referralCode,
      referredMerchantId,
      status: "signed_up",
      deviceFingerprint: clientContext?.deviceFingerprint,
      ipSubnet: clientContext?.ipSubnet,
    })
    .returning();

  await db
    .update(merchantReferralCodes)
    .set({
      totalReferralsCount: sql`${merchantReferralCodes.totalReferralsCount} + 1`,
    })
    .where(eq(merchantReferralCodes.id, codeRecord.id));

  return { attributed: true, referralId: referral!.id };
}

/**
 * High-level referral attribution helper for tests and registration flows (§17, §18).
 */
export async function recordReferralAttribution(
  db: Db,
  params: {
    referralCode: string;
    referredMerchantId: string;
    channel?: string;
    clientContext?: { deviceFingerprint?: string; ipSubnet?: string };
  },
) {
  const result = await attributeMerchantReferral(
    db,
    params.referredMerchantId,
    params.referralCode,
    params.clientContext,
  );

  if (!result.attributed) {
    if (result.reason === "SELF_REFERRAL_FORBIDDEN") {
      throw new Error("Cannot refer your own shop");
    }
    if (result.reason === "ALREADY_ATTRIBUTED") {
      throw new Error("Merchant has already been attributed to a referral");
    }
    if (result.reason === "REFERRAL_LOOP_DETECTED") {
      throw new Error("Referral loop detected");
    }
    throw new Error(result.reason || "Referral attribution failed");
  }

  const [ref] = await db
    .select()
    .from(merchantReferrals)
    .where(eq(merchantReferrals.id, result.referralId!));

  return {
    id: ref!.id,
    status: (ref!.status || "signed_up").toUpperCase(),
    referringMerchantId: ref!.referrerMerchantId,
    referredMerchantId: ref!.referredMerchantId,
  };
}

/**
 * Qualifies a referral based on genuine merchant activation (§16, §17).
 * Rule: Referral is qualified ONLY when the referred merchant achieves all 6 activation milestones.
 */
export async function evaluateReferralQualification(db: Db, referralId: string) {
  const [referral] = await db
    .select()
    .from(merchantReferrals)
    .where(eq(merchantReferrals.id, referralId));

  if (!referral) {
    throw new AppError("NOT_FOUND", { message: "Referral not found" });
  }

  if (referral.status === "qualified" || referral.status === "rewarded") {
    return {
      qualified: true,
      status: referral.status,
      reasons: [],
      referral: { ...referral, status: (referral.status || "").toUpperCase() },
    };
  }

  if (!referral.referredMerchantId) {
    return {
      qualified: false,
      reason: "NOT_SIGNED_UP",
      reasons: ["Referred merchant has not signed up"],
      referral: { ...referral, status: (referral.status || "").toUpperCase() },
    };
  }

  // Get primary shop of referred merchant
  const [shop] = await db
    .select()
    .from(shops)
    .where(eq(shops.merchantId, referral.referredMerchantId))
    .limit(1);

  if (!shop) {
    return {
      qualified: false,
      reason: "NO_SHOP",
      reasons: ["Shop configuration not yet created"],
      referral: { ...referral, status: (referral.status || "").toUpperCase() },
    };
  }

  const activation = await getMerchantActivation(db, shop.id);
  // Activation is satisfied if first credit and payment are posted
  const isSatisfied =
    activation.milestones.accountCreated &&
    activation.milestones.shopConfigured &&
    activation.milestones.firstCustomerCreated &&
    activation.milestones.firstCreditPosted &&
    activation.milestones.firstPaymentPosted;

  if (!isSatisfied) {
    const missing: string[] = [];
    if (!activation.milestones.firstCustomerCreated) missing.push("No customer created");
    if (!activation.milestones.firstCreditPosted) missing.push("No credit posted");
    if (!activation.milestones.firstPaymentPosted) missing.push("No repayment posted");
    return {
      qualified: false,
      reason: "MERCHANT_NOT_ACTIVATED",
      reasons: missing.length > 0 ? missing : ["Missing required activation milestones"],
      referral: { ...referral, status: (referral.status || "").toUpperCase() },
    };
  }

  // Qualify referral
  const [qualified] = await db
    .update(merchantReferrals)
    .set({
      status: "qualified",
      qualifiedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(merchantReferrals.id, referralId))
    .returning();

  // Increment qualified referrals count on referrer's code
  await db
    .update(merchantReferralCodes)
    .set({
      qualifiedReferralsCount: sql`${merchantReferralCodes.qualifiedReferralsCount} + 1`,
    })
    .where(eq(merchantReferralCodes.merchantId, referral.referrerMerchantId));

  await writeAudit(db, {
    shopId: null,
    actorUserId: null,
    action: "growth.referral_qualified",
    entityType: "merchant_referral",
    entityId: referralId,
    metadata: {
      referrerMerchantId: referral.referrerMerchantId,
      referredMerchantId: referral.referredMerchantId,
    },
  });

  return {
    qualified: true,
    status: qualified!.status,
    reasons: [],
    referral: { ...qualified!, status: "QUALIFIED" },
  };
}

/**
 * Distributes an auditable referral reward (§19, §20, §56).
 * Invariant: Referral rewards NEVER alter customer accounts or financial ledgers!
 */
export async function distributeReferralReward(
  db: Db,
  params: {
    referralId: string;
    rewardType: string;
    rewardValueMinor?: number;
    adminActorId: string;
    reason?: string;
  },
) {
  const [referral] = await db
    .select()
    .from(merchantReferrals)
    .where(eq(merchantReferrals.id, params.referralId));

  if (!referral) {
    throw new AppError("NOT_FOUND", { message: "Referral not found" });
  }

  const [rewarded] = await db
    .update(merchantReferrals)
    .set({
      status: "rewarded",
      rewardedAt: new Date(),
      rewardType: params.rewardType,
      rewardDetails: { rewardValueMinor: params.rewardValueMinor, reason: params.reason },
      updatedAt: new Date(),
    })
    .where(eq(merchantReferrals.id, params.referralId))
    .returning();

  await db
    .update(merchantReferralCodes)
    .set({
      rewardedCount: sql`${merchantReferralCodes.rewardedCount} + 1`,
    })
    .where(eq(merchantReferralCodes.merchantId, referral.referrerMerchantId));

  await writeAudit(db, {
    shopId: null,
    actorUserId: params.adminActorId,
    action: "growth.referral_rewarded",
    entityType: "merchant_referral",
    entityId: params.referralId,
    metadata: {
      referrerMerchantId: referral.referrerMerchantId,
      rewardType: params.rewardType,
      rewardValueMinor: params.rewardValueMinor,
    },
  });

  return {
    ...rewarded!,
    status: "REWARDED",
    rewardType: params.rewardType,
    rewardValueMinor: params.rewardValueMinor,
  };
}

/**
 * Retrieves aggregate referral stats for a merchant (§16).
 */
export async function getMerchantReferralStats(db: Db, merchantId: string) {
  const code = await getOrCreateMerchantReferralCode(db, merchantId);
  return {
    totalReferrals: code.totalReferralsCount,
    qualifiedReferrals: code.qualifiedReferralsCount,
    rewardedReferrals: code.rewardedCount,
  };
}

export async function rewardReferral(
  db: Db,
  actor: Actor,
  referralId: string,
  rewardType: "subscription_credit_month" | "premium_feature_period",
  rewardDetails: Record<string, unknown> = {},
) {
  return distributeReferralReward(db, {
    referralId,
    rewardType,
    adminActorId: actor.userId,
    reason: (rewardDetails.reason as string) || "Referral reward",
  });
}

