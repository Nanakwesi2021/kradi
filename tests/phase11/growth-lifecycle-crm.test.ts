import { beforeAll, describe, expect, it } from "vitest";
import { getDb } from "@/server/db/client";
import { adminSession, customerIn, merchantWithShop, op } from "../helpers";
import {
  evaluateMerchantLifecycle,
  calculateMerchantHealthScore,
  evaluateChurnRisk,
  getOrUpdateCrmProfile,
  queryMerchantSegments,
  createCrmTask,
  updateCrmTask,
} from "@/server/growth/lifecycle";
import { postCredit, recordPayment } from "@/server/domain/ledger";

describe("Phase 11: Merchant Lifecycle, CRM & Churn Detection (§5, §7–§10, §39–§41)", () => {
  // Create and migrate the in-memory database under the hook timeout, not inside the first test.
  beforeAll(async () => {
    await getDb();
  });

  it("evaluates deterministic merchant lifecycle transitions and milestone progression", async () => {
    const db = await getDb();
    const { ctx } = await merchantWithShop(db, "Lifecycle Shop " + op().slice(0, 6));

    // 1. Initial shop setup without customer -> ONBOARDING
    const initialEval = await evaluateMerchantLifecycle(db, ctx.shop.merchantId);
    expect(initialEval.status).toBe("ONBOARDING");
    expect(initialEval.milestones.hasShop).toBe(true);
    expect(initialEval.milestones.hasCustomer).toBe(false);
    expect(initialEval.milestones.hasCredit).toBe(false);

    // 2. Add customer
    const cust = await customerIn(db, ctx);
    const afterCust = await evaluateMerchantLifecycle(db, ctx.shop.merchantId);
    expect(afterCust.milestones.hasCustomer).toBe(true);
    expect(afterCust.milestones.hasCredit).toBe(false);
    expect(afterCust.status).toBe("ONBOARDING");

    // 3. Post first credit transaction
    await postCredit(db, ctx, cust.id, {
      amountMinor: 2500,
      operationId: op(),
      overrideLimit: false,
      notify: false,
    });
    const afterCredit = await evaluateMerchantLifecycle(db, ctx.shop.merchantId);
    expect(afterCredit.milestones.hasCredit).toBe(true);
    expect(afterCredit.milestones.hasRepayment).toBe(false);
    expect(afterCredit.status).toBe("ONBOARDING");

    // 4. Post first repayment transaction -> All 6 activation milestones satisfied!
    await recordPayment(db, ctx, cust.id, {
      amountMinor: 2500,
      operationId: op(),
      method: "cash",
      notify: false,
    });
    const afterRepayment = await evaluateMerchantLifecycle(db, ctx.shop.merchantId);
    expect(afterRepayment.milestones.hasRepayment).toBe(true);
    expect(afterRepayment.milestones.hasSuccessfulSync).toBe(true);
    expect(["ACTIVATED", "ACTIVE"]).toContain(afterRepayment.status);
  });

  it("calculates internal operational health score without public credit scores (§9, §62)", async () => {
    const db = await getDb();
    const { ctx } = await merchantWithShop(db, "Health Shop " + op().slice(0, 6));

    const health = await calculateMerchantHealthScore(db, ctx.shop.merchantId);
    expect(health.score).toBeGreaterThanOrEqual(0);
    expect(health.score).toBeLessThanOrEqual(100);
    expect(["CRITICAL", "POOR", "FAIR", "HEALTHY", "EXCELLENT"]).toContain(health.healthRating);

    // Verifies score is strictly internal operational diagnostics
    expect(health.details).toBeDefined();
    expect(typeof health.details.activityScore).toBe("number");
    expect(typeof health.details.syncScore).toBe("number");
    expect(typeof health.details.supportScore).toBe("number");
  });

  it("detects rule-based churn risk based on configurable thresholds (§10)", async () => {
    const db = await getDb();
    const { ctx } = await merchantWithShop(db, "Churn Shop " + op().slice(0, 6));

    const churn = await evaluateChurnRisk(db, ctx.shop.merchantId, {
      inactivityDaysThreshold: 14,
      transactionDropPercentThreshold: 50,
      syncFailureThreshold: 3,
    });

    expect(typeof churn.isAtRisk).toBe("boolean");
    expect(churn.riskLevel).toBeDefined();
    expect(Array.isArray(churn.reasons)).toBe(true);
  });

  it("manages merchant CRM profiles, segmentation, and customer success tasks (§7, §8, §39, §40)", async () => {
    const db = await getDb();
    const { actor: admin } = await adminSession(db, "support_admin", { stepUp: true });
    const { ctx } = await merchantWithShop(db, "CRM Shop " + op().slice(0, 6));

    // 1. Get or update CRM profile
    const profile = await getOrUpdateCrmProfile(db, ctx.shop.merchantId, {
      region: "Casablanca-Settat",
      province: "Casablanca",
      city: "Casablanca",
      acquisitionSource: "sales_team",
      internalNotes: "Met owner during neighbourhood merchant tour.",
      actorAdminId: admin.userId,
    });

    expect(profile.merchantId).toBe(ctx.shop.merchantId);
    expect(profile.region).toBe("Casablanca-Settat");
    expect(profile.acquisitionSource).toBe("sales_team");
    expect(profile.internalNotes).toContain("neighbourhood merchant tour");

    // 2. Query merchant segments
    const segments = await queryMerchantSegments(db, "onboarding");
    expect(Array.isArray(segments)).toBe(true);

    // 3. Create customer success task
    const task = await createCrmTask(db, {
      merchantId: ctx.shop.merchantId,
      assignedAdminId: admin.userId,
      title: "Follow up on first repayment recording",
      description: "Assist shopkeeper with recording first repayment over cash drawer.",
      priority: "high",
      dueDate: new Date(Date.now() + 86400000 * 3),
      actorAdminId: admin.userId,
    });

    expect(task.id).toBeDefined();
    expect(task.status).toBe("OPEN");
    expect(task.priority).toBe("high");

    // 4. Update task state
    const updated = await updateCrmTask(db, task.id, {
      status: "IN_PROGRESS",
      actorAdminId: admin.userId,
    });
    expect(updated.status).toBe("IN_PROGRESS");
  });
});
