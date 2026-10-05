import { beforeAll, describe, expect, it } from "vitest";
import { getDb } from "@/server/db/client";
import { adminSession, customerIn, merchantWithShop, op } from "../helpers";
import { getMerchantHealth } from "@/server/admin/merchant-health";
import { listPilotFeedback, submitPilotFeedback, updateFeedbackStatus } from "@/server/admin/feedback";
import { runDataQualityAudit } from "@/server/reporting/data-quality";
import { postCredit } from "@/server/domain/ledger";

describe("Phase 9: Pilot Support Operations & Data Quality (§16, §18, §22, §27)", () => {
  // Create and migrate the in-memory database under the hook timeout, not inside the first test.
  beforeAll(async () => {
    await getDb();
  });

  it("derives merchant operational health indicators without leaking private data (§16)", async () => {
    const db = await getDb();
    const { actor: admin } = await adminSession(db, "support_admin", { stepUp: true });
    const { ctx } = await merchantWithShop(db);

    const health = await getMerchantHealth(db, admin, ctx.shop.id);
    expect(health.shopId).toBe(ctx.shop.id);
    expect(health.businessName).toBe(ctx.shop.name);
    expect(["healthy", "attention_needed", "at_risk"]).toContain(health.health);
    expect(health.activationScore).toBeGreaterThanOrEqual(0);
    expect(health.pendingSyncCount).toBe(0);
    expect(health.openSupportCases).toBe(0);
  });

  it("submits and manages pilot feedback with safe diagnostic metadata (§18, §22)", async () => {
    const db = await getDb();
    const { actor: admin } = await adminSession(db, "support_admin", { stepUp: true });
    const { ctx } = await merchantWithShop(db);

    // 1. Merchant submits feedback
    const feedback = await submitPilotFeedback(
      db,
      ctx,
      {
        category: "balance_trust",
        satisfactionScore: 5,
        easeRating: 5,
        balanceTrustScore: 5,
        painPoint: "None, customers appreciate the SMS receipt",
        suggestedImprovement: "WhatsApp sharing would be great",
        diagnosticMetadata: {
          appVersion: "0.9.0",
          platform: "Android PWA",
          networkStatus: "4G",
          lastSyncTime: new Date().toISOString(),
        },
      },
      {
        merchantId: ctx.shop.merchantId,
        shopId: ctx.shop.id,
      },
    );

    expect(feedback.id).toBeDefined();
    expect(feedback.status).toBe("new");
    expect(feedback.category).toBe("balance_trust");

    // 2. Admin lists feedback
    const items = await listPilotFeedback(db, admin, { category: "balance_trust" });
    const found = items.find((i) => i.id === feedback.id);
    expect(found).toBeDefined();
    expect(found?.shopName).toBe(ctx.shop.name);

    // 3. Admin updates feedback status to reviewed
    const updated = await updateFeedbackStatus(db, admin, feedback.id, {
      status: "reviewed",
      note: "Positive merchant feedback shared with product team",
    });
    expect(updated.status).toBe("reviewed");
  });

  it("runs automated data quality audit and proves ledger integrity (§27)", async () => {
    const db = await getDb();
    const { actor: admin } = await adminSession(db, "platform_owner", { stepUp: true });
    const { ctx } = await merchantWithShop(db);
    const cust = await customerIn(db, ctx);

    // Post credit
    await postCredit(db, ctx, cust.id, {
      amountMinor: 25_000,
      operationId: op(),
      overrideLimit: false,
      notify: false,
    });

    // Run data quality audit
    const report = await runDataQualityAudit(db, admin);
    expect(report.totalChecksRun).toBeGreaterThanOrEqual(6);
    expect(report.failedChecks).toBe(0);
    expect(report.isHealthy).toBe(true);
    expect(report.anomalies).toHaveLength(0);
  });
});
