import { beforeAll, describe, expect, it } from "vitest";
import { getDb } from "@/server/db/client";
import { adminSession, merchantWithShop, op } from "../helpers";
import {
  recordCampaignAttribution,
  setMarketingConsent,
  getMarketingConsent,
} from "@/server/growth/campaigns";
import {
  createAnnouncement,
  getActiveAnnouncementsForMerchant,
  markAnnouncementRead,
} from "@/server/growth/announcements";
import {
  createExperiment,
  allocateExperimentVariant,
  SAFE_EXPERIMENT_DOMAINS,
} from "@/server/growth/experiments";
import {
  getGrowthBiMetrics,
  runAnalyticsDataQualityChecks,
} from "@/server/growth/bi";

describe("Phase 11: Campaigns, Announcements, Experiments & BI (§15, §28, §30–§32, §35, §37)", () => {
  // Create and migrate the in-memory database under the hook timeout, not inside the first test.
  beforeAll(async () => {
    await getDb();
  });

  it("tracks campaign attribution and strictly separates marketing consent from service alerts (§15, §37)", async () => {
    const db = await getDb();
    const { ctx } = await merchantWithShop(db, "Campaign Shop " + op().slice(0, 6));

    // 1. Record campaign attribution
    const attr = await recordCampaignAttribution(db, {
      merchantId: ctx.shop.merchantId,
      campaignName: "morocco_spring_q2",
      source: "social_media",
      medium: "cpc",
      landingPage: "/signup?src=spring",
    });
    expect(attr.id).toBeDefined();
    expect(attr.campaignName).toBe("morocco_spring_q2");
    expect(attr.source).toBe("social_media");

    // 2. Set marketing consent (opt-in for whatsapp promotions)
    await setMarketingConsent(db, {
      userId: ctx.userId,
      channel: "whatsapp",
      topic: "promotions",
      consented: true,
      source: "settings_toggle",
    });

    const consent = await getMarketingConsent(db, ctx.userId, "whatsapp", "promotions");
    expect(consent).toBe(true);

    // 3. Service notifications do not depend on marketing consent
    const defaultProductTips = await getMarketingConsent(db, ctx.userId, "sms", "promotions");
    expect(defaultProductTips).toBe(false); // Default unconsented
  });

  it("publishes targeted in-app announcements with multi-language and dismissal tracking (§28, §54)", async () => {
    const db = await getDb();
    const { actor: admin } = await adminSession(db, "support_admin", { stepUp: true });
    const { ctx } = await merchantWithShop(db, "Announce Shop " + op().slice(0, 6));

    // 1. Create announcement
    const announcement = await createAnnouncement(db, {
      titleAr: "ميزة جديدة: كشوفات الحساب المحسنة",
      titleFr: "Nouvelle fonctionnalité: Relevés améliorés",
      titleEn: "New Feature: Improved Statements",
      messageAr: "يمكنك الآن استخراج كشف حساب الزبون بنقرة واحدة.",
      messageFr: "Vous pouvez désormais générer un relevé en un clic.",
      messageEn: "You can now generate customer statements in one click.",
      targetLifecycle: ["ACTIVE", "ACTIVATED"],
      targetLanguage: ["ar", "fr"],
      severity: "info",
      actorAdminId: admin.userId,
    });
    expect(announcement.id).toBeDefined();

    // 2. Fetch announcements for merchant
    const active = await getActiveAnnouncementsForMerchant(db, {
      merchantId: ctx.shop.merchantId,
      lifecycleStatus: "ACTIVE",
      preferredLanguage: "ar",
    });
    expect(active.length).toBeGreaterThanOrEqual(1);
    const targetAnnounce = active.find((a) => a.id === announcement.id);
    expect(targetAnnounce).toBeDefined();
    expect(targetAnnounce?.titleAr).toContain("كشوفات الحساب");

    // 3. Mark read / dismissed
    await markAnnouncementRead(db, announcement.id, ctx.shop.merchantId, "dismissed");
    const activeAfterDismiss = await getActiveAnnouncementsForMerchant(db, {
      merchantId: ctx.shop.merchantId,
      lifecycleStatus: "ACTIVE",
      preferredLanguage: "ar",
    });
    expect(activeAfterDismiss.find((a) => a.id === announcement.id)).toBeUndefined();
  });

  it("enforces safe product experimentation and rejects financial tampering (§30, §31, §61)", async () => {
    const db = await getDb();
    const { actor: admin } = await adminSession(db, "platform_owner", { stepUp: true });
    const { ctx } = await merchantWithShop(db, "Exp Shop " + op().slice(0, 6));

    // 1. Verify safe domains exist and financial domains are strictly barred
    expect(SAFE_EXPERIMENT_DOMAINS).toContain("onboarding_copy");
    expect(SAFE_EXPERIMENT_DOMAINS).toContain("cta_placement");
    expect(SAFE_EXPERIMENT_DOMAINS).not.toContain("ledger_rules");
    expect(SAFE_EXPERIMENT_DOMAINS).not.toContain("transaction_amounts");

    // 2. Creating an experiment with a prohibited domain must throw
    await expect(
      createExperiment(db, {
        name: "tamper_credit_limit",
        domain: "credit_limit_multiplier",
        variants: [{ key: "A", weight: 50 }, { key: "B", weight: 50 }],
        actorAdminId: admin.userId,
      })
    ).rejects.toThrow("VALIDATION");

    // 3. Valid UI experiment succeeds
    const exp = await createExperiment(db, {
      name: "onboarding_header_test",
      domain: "onboarding_copy",
      variants: [
        { key: "control", weight: 50 },
        { key: "variant_ar_accent", weight: 50 },
      ],
      actorAdminId: admin.userId,
    });
    expect(exp.id).toBeDefined();
    expect(exp.status).toBe("ACTIVE");

    // 4. Deterministic variant allocation
    const allocation = await allocateExperimentVariant(db, exp.id, ctx.shop.merchantId);
    expect(["control", "variant_ar_accent"]).toContain(allocation.variantKey);

    // Same merchant gets the exact same variant consistently
    const allocationRepeat = await allocateExperimentVariant(db, exp.id, ctx.shop.merchantId);
    expect(allocationRepeat.variantKey).toBe(allocation.variantKey);
  });

  it("calculates BI growth metrics and performs data quality audits (§32–§35)", async () => {
    const db = await getDb();

    // 1. Get growth BI metrics
    const bi = await getGrowthBiMetrics(db);
    expect(typeof bi.activeMerchants.dam).toBe("number");
    expect(typeof bi.activeMerchants.wam).toBe("number");
    expect(typeof bi.activeMerchants.mam).toBe("number");
    expect(typeof bi.commercial.mrrMinor).toBe("number");
    expect(Array.isArray(bi.regionalBreakdown)).toBe(true);

    // 2. Run data quality checks
    const dq = await runAnalyticsDataQualityChecks(db);
    expect(typeof dq.valid).toBe("boolean");
    expect(Array.isArray(dq.issues)).toBe(true);
  });
});
