import "server-only";
import { and, desc, eq, isNull, lte, or, gte, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client";
import { announcementReads, inAppAnnouncements, merchants } from "../db/schema";
import type { Actor } from "../auth/context";
import { requireAdminPermission } from "../admin/core";
import { writeAudit } from "../domain/audit";

export const announcementSchema = z.object({
  title: z.string().trim().min(3).max(160).optional(),
  message: z.string().trim().min(5).max(2000).optional(),
  titleAr: z.string().trim().optional(),
  titleFr: z.string().trim().optional(),
  titleEn: z.string().trim().optional(),
  messageAr: z.string().trim().optional(),
  messageFr: z.string().trim().optional(),
  messageEn: z.string().trim().optional(),
  targetLifecycle: z.array(z.string()).optional(),
  targetLanguage: z.array(z.string()).optional(),
  locale: z.enum(["all", "ar", "fr", "en"]).default("all"),
  targetAudience: z
    .object({
      cohorts: z.array(z.string()).optional(),
      plans: z.array(z.string()).optional(),
      lifecycles: z.array(z.string()).optional(),
      segments: z.array(z.string()).optional(),
    })
    .default({}),
  severity: z.enum(["info", "tip", "feature", "warning"]).default("info"),
  ctaText: z.string().trim().max(50).optional(),
  ctaUrl: z.string().trim().max(200).optional(),
  startsAt: z.string().datetime().optional(),
  endsAt: z.string().datetime().optional(),
  isActive: z.boolean().default(true),
  actorAdminId: z.string().uuid().optional(),
});

export type AnnouncementInput = z.input<typeof announcementSchema>;

/**
 * Creates an in-app announcement (§28).
 */
export async function createAnnouncement(
  db: Db,
  actorOrInput: Actor | AnnouncementInput,
  maybeInput?: AnnouncementInput,
) {
  let actorUserId: string;
  let input: AnnouncementInput;

  if (maybeInput && typeof actorOrInput === "object" && "userId" in actorOrInput) {
    requireAdminPermission(actorOrInput, "configuration.update");
    actorUserId = actorOrInput.userId;
    input = maybeInput;
  } else {
    input = actorOrInput as AnnouncementInput;
    actorUserId = input.actorAdminId ?? "00000000-0000-0000-0000-000000000000";
  }

  const title = input.title ?? input.titleAr ?? input.titleFr ?? input.titleEn ?? "Announcement";
  const message = input.message ?? input.messageAr ?? input.messageFr ?? input.messageEn ?? "Message";

  const targetAudience = {
    ...input.targetAudience,
    lifecycles: input.targetLifecycle ?? input.targetAudience?.lifecycles,
    languages: input.targetLanguage,
    multilingual: {
      titleAr: input.titleAr,
      titleFr: input.titleFr,
      titleEn: input.titleEn,
      messageAr: input.messageAr,
      messageFr: input.messageFr,
      messageEn: input.messageEn,
    },
  };

  const [created] = await db
    .insert(inAppAnnouncements)
    .values({
      title,
      message,
      locale: input.locale,
      targetAudience,
      severity: input.severity,
      ctaText: input.ctaText,
      ctaUrl: input.ctaUrl,
      startsAt: input.startsAt ? new Date(input.startsAt) : new Date(),
      endsAt: input.endsAt ? new Date(input.endsAt) : null,
      isActive: input.isActive,
      createdBy: actorUserId,
    })
    .returning();

  await writeAudit(db, {
    shopId: null,
    actorUserId,
    action: "growth.announcement_created",
    entityType: "in_app_announcement",
    entityId: created!.id,
    metadata: { title, locale: input.locale },
  });

  return {
    ...created!,
    titleAr: input.titleAr,
    titleFr: input.titleFr,
    titleEn: input.titleEn,
    messageAr: input.messageAr,
    messageFr: input.messageFr,
    messageEn: input.messageEn,
  };
}

/**
 * Fetches active announcements targeted to a user (§28).
 */
export async function getActiveAnnouncementsForUser(
  db: Db,
  userId: string,
  userContext: {
    locale?: string;
    lifecycle?: string;
    segment?: string;
    cohortId?: string;
  },
) {
  const now = new Date();

  // Fetch active announcements within date window
  const candidates = await db
    .select()
    .from(inAppAnnouncements)
    .where(
      and(
        eq(inAppAnnouncements.isActive, true),
        lte(inAppAnnouncements.startsAt, now),
        or(isNull(inAppAnnouncements.endsAt), gte(inAppAnnouncements.endsAt, now)),
      ),
    )
    .orderBy(desc(inAppAnnouncements.startsAt));

  // Fetch dismissed IDs for this user
  const reads = await db
    .select({ announcementId: announcementReads.announcementId, dismissedAt: announcementReads.dismissedAt })
    .from(announcementReads)
    .where(eq(announcementReads.userId, userId));

  const dismissedSet = new Set(
    reads.filter((r) => r.dismissedAt !== null).map((r) => r.announcementId),
  );

  return candidates
    .filter((a) => {
      if (dismissedSet.has(a.id)) return false;

      if (a.locale !== "all" && userContext.locale && a.locale !== userContext.locale) {
        return false;
      }

      const target = a.targetAudience as {
        cohorts?: string[];
        plans?: string[];
        lifecycles?: string[];
        segments?: string[];
        languages?: string[];
        multilingual?: {
          titleAr?: string;
          titleFr?: string;
          titleEn?: string;
          messageAr?: string;
          messageFr?: string;
          messageEn?: string;
        };
      };

      if (target.cohorts && target.cohorts.length > 0 && userContext.cohortId) {
        if (!target.cohorts.includes(userContext.cohortId)) return false;
      }

      if (target.lifecycles && target.lifecycles.length > 0 && userContext.lifecycle) {
        if (!target.lifecycles.includes(userContext.lifecycle) && !target.lifecycles.includes(userContext.lifecycle.toUpperCase())) {
          return false;
        }
      }

      if (target.languages && target.languages.length > 0 && userContext.locale) {
        if (!target.languages.includes(userContext.locale)) return false;
      }

      if (target.segments && target.segments.length > 0 && userContext.segment) {
        if (!target.segments.includes(userContext.segment)) return false;
      }

      return true;
    })
    .map((a) => {
      const target = a.targetAudience as {
        multilingual?: {
          titleAr?: string;
          titleFr?: string;
          titleEn?: string;
          messageAr?: string;
          messageFr?: string;
          messageEn?: string;
        };
      };
      const multi = target?.multilingual;
      return {
        ...a,
        titleAr: multi?.titleAr,
        titleFr: multi?.titleFr,
        titleEn: multi?.titleEn,
        messageAr: multi?.messageAr,
        messageFr: multi?.messageFr,
        messageEn: multi?.messageEn,
      };
    });
}

/**
 * Fetches active announcements targeted to a merchant (§28).
 */
export async function getActiveAnnouncementsForMerchant(
  db: Db,
  params: {
    merchantId: string;
    lifecycleStatus?: string;
    preferredLanguage?: string;
  },
) {
  // Resolve owner user ID for merchant
  const [merchant] = await db
    .select({ ownerUserId: merchants.ownerUserId })
    .from(merchants)
    .where(eq(merchants.id, params.merchantId));

  const userId = merchant?.ownerUserId ?? params.merchantId;

  return getActiveAnnouncementsForUser(db, userId, {
    locale: params.preferredLanguage ?? "ar",
    lifecycle: params.lifecycleStatus,
  });
}

/**
 * Marks an announcement as read or dismissed.
 */
export async function markAnnouncementRead(
  db: Db,
  announcementId: string,
  userOrMerchantId: string,
  action: "read" | "dismissed",
) {
  // Check if merchantId passed
  const [merchant] = await db
    .select({ ownerUserId: merchants.ownerUserId })
    .from(merchants)
    .where(eq(merchants.id, userOrMerchantId));

  const resolvedUserId = merchant?.ownerUserId ?? userOrMerchantId;
  const now = new Date();

  const [read] = await db
    .insert(announcementReads)
    .values({
      announcementId,
      userId: resolvedUserId,
      readAt: now,
      dismissedAt: action === "dismissed" ? now : null,
    })
    .onConflictDoUpdate({
      target: [announcementReads.announcementId, announcementReads.userId],
      set: {
        dismissedAt: action === "dismissed" ? now : sql`announcement_reads.dismissed_at`,
      },
    })
    .returning();

  return read!;
}
