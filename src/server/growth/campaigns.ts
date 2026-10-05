import "server-only";
import { and, eq, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { campaignAttributions, marketingConsents } from "../db/schema";
import { writeAudit } from "../domain/audit";

export const ACQUISITION_SOURCES = [
  "direct",
  "referral",
  "social_media",
  "partner",
  "event",
  "campaign",
  "qr_campaign",
  "sales_team",
  "organic",
] as const;
export type AcquisitionSource = (typeof ACQUISITION_SOURCES)[number];

export const MARKETING_CHANNELS = ["sms", "whatsapp", "email", "push"] as const;
export type MarketingChannel = (typeof MARKETING_CHANNELS)[number];

export const MARKETING_CONSENT_TYPES = [
  "marketing_announcements",
  "product_tips",
  "promotional_offers",
] as const;
export type MarketingConsentType = (typeof MARKETING_CONSENT_TYPES)[number];

/**
 * Records an inbound campaign visit (§14, §15).
 */
export async function recordCampaignAttribution(
  db: Db,
  input: {
    merchantId?: string;
    campaignName: string;
    source: AcquisitionSource;
    medium?: string;
    landingPage?: string;
    visitorSessionId?: string;
  },
) {
  const [row] = await db
    .insert(campaignAttributions)
    .values({
      merchantId: input.merchantId,
      campaignName: input.campaignName,
      source: input.source,
      medium: input.medium,
      landingPage: input.landingPage,
      visitorSessionId: input.visitorSessionId,
    })
    .returning();

  return row!;
}

/**
 * Links a registered merchant to their attribution record upon signup (§15).
 */
export async function attributeMerchantToCampaign(
  db: Db,
  merchantId: string,
  attributionId: string,
) {
  const [updated] = await db
    .update(campaignAttributions)
    .set({
      merchantId,
      convertedAt: new Date(),
    })
    .where(eq(campaignAttributions.id, attributionId))
    .returning();

  return updated;
}

/**
 * Manages explicit marketing consent (§37).
 * Invariant: Service notifications are separate and cannot be overridden by marketing opt-outs.
 */
export async function setMarketingConsent(
  db: Db,
  userOrParams:
    | string
    | {
        userId: string;
        channel: string;
        topic?: string;
        consentType?: string;
        consented?: boolean;
        isOptedIn?: boolean;
        source?: string;
        ipAddress?: string;
      },
  maybeInput?: {
    channel: MarketingChannel;
    consentType: MarketingConsentType;
    isOptedIn: boolean;
    source?: string;
    ipAddress?: string;
  },
) {
  let userId: string;
  let channel: MarketingChannel;
  let consentType: MarketingConsentType;
  let isOptedIn: boolean;
  let source: string | undefined;
  let ipAddress: string | undefined;

  if (typeof userOrParams === "string") {
    userId = userOrParams;
    channel = maybeInput!.channel;
    consentType = maybeInput!.consentType;
    isOptedIn = maybeInput!.isOptedIn;
    source = maybeInput!.source;
    ipAddress = maybeInput!.ipAddress;
  } else {
    userId = userOrParams.userId;
    channel = userOrParams.channel as MarketingChannel;
    consentType = (userOrParams.topic ?? userOrParams.consentType ?? "promotions") as MarketingConsentType;
    isOptedIn = userOrParams.consented ?? userOrParams.isOptedIn ?? false;
    source = userOrParams.source;
    ipAddress = userOrParams.ipAddress;
  }

  const now = new Date();
  const [consent] = await db
    .insert(marketingConsents)
    .values({
      userId,
      channel,
      consentType,
      isOptedIn,
      optedInAt: isOptedIn ? now : null,
      optedOutAt: isOptedIn ? null : now,
      source: source ?? "user_settings",
      ipAddress,
    })
    .onConflictDoUpdate({
      target: [marketingConsents.userId, marketingConsents.channel, marketingConsents.consentType],
      set: {
        isOptedIn,
        optedInAt: isOptedIn ? now : sql`marketing_consents.opted_in_at`,
        optedOutAt: isOptedIn ? null : now,
        source: source ?? "user_settings",
      },
    })
    .returning();

  await writeAudit(db, {
    shopId: null,
    actorUserId: userId,
    action: "growth.marketing_consent_updated",
    entityType: "marketing_consent",
    entityId: consent!.id,
    metadata: {
      channel,
      consentType,
      isOptedIn,
    },
  });

  return consent!;
}

/**
 * Checks whether a user has explicitly opted into a marketing communication.
 */
export async function hasMarketingConsent(
  db: Db,
  userId: string,
  channel: MarketingChannel | string,
  consentType: MarketingConsentType | string,
): Promise<boolean> {
  const [record] = await db
    .select({ isOptedIn: marketingConsents.isOptedIn })
    .from(marketingConsents)
    .where(
      and(
        eq(marketingConsents.userId, userId),
        eq(marketingConsents.channel, channel as MarketingChannel),
        eq(marketingConsents.consentType, consentType as MarketingConsentType),
      ),
    );

  return record?.isOptedIn ?? false;
}

export const getMarketingConsent = hasMarketingConsent;
