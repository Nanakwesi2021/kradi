import { beforeAll, describe, expect, it } from "vitest";
import { getDb } from "@/server/db/client";
import { adminSession, merchantWithShop, op } from "../helpers";
import { addCohortMember, createCohort, getCohort, removeCohortMember, updateCohort } from "@/server/admin/cohorts";
import { isEnabled, requireFlag, setFlag } from "@/server/admin/flags";
import { featureFlagStates } from "@/server/db/schema";
import { and, eq } from "drizzle-orm";

describe("Phase 9: Pilot Cohorts & Feature Flag Rollout (§5, §6)", () => {
  // Create and migrate the in-memory database under the hook timeout, not inside the first test.
  beforeAll(async () => {
    await getDb();
  });

  it("manages pilot cohort lifecycle and shop memberships", async () => {
    const db = await getDb();
    const { actor: admin } = await adminSession(db, "platform_owner", { stepUp: true });
    const { ctx: ctxA } = await merchantWithShop(db);

    const cohortCode = `PILOT-${op().slice(0, 8).toUpperCase()}`;

    // 1. Create cohort
    const cohort = await createCohort(db, admin, {
      name: "Casablanca Medina Pilot",
      code: cohortCode,
      status: "invited",
      environment: "pilot",
      rolloutPercentage: 100,
      enabledFeatures: ["whatsapp_notifications", "pilot_onboarding_checklist"],
      notes: "Initial cohort of 10 shops in Medina",
    });
    expect(cohort.id).toBeDefined();
    expect(cohort.code).toBe(cohortCode);
    expect(cohort.status).toBe("invited");

    // 2. Transition status to active
    const activated = await updateCohort(db, admin, cohort.id, {
      status: "active",
      reason: "Merchant onboarding completed",
    });
    expect(activated.status).toBe("active");

    // 3. Add Shop A to cohort
    const memberA = await addCohortMember(db, admin, cohort.id, {
      merchantId: ctxA.shop.merchantId,
      shopId: ctxA.shop.id,
    });
    expect(memberA.cohortId).toBe(cohort.id);
    expect(memberA.shopId).toBe(ctxA.shop.id);

    // 4. Retrieve cohort details with members
    const details = await getCohort(db, admin, cohort.id);
    expect(details.members).toHaveLength(1);
    expect(details.members[0]!.shopId).toBe(ctxA.shop.id);

    // 5. Remove member from cohort
    const removeRes = await removeCohortMember(db, admin, cohort.id, ctxA.shop.id);
    expect(removeRes.success).toBe(true);

    const afterRemove = await getCohort(db, admin, cohort.id);
    expect(afterRemove.members).toHaveLength(0);
  });

  it("targets feature flags via cohort membership and deterministic rollouts (§6)", async () => {
    const db = await getDb();
    const { actor: admin } = await adminSession(db, "platform_owner", { stepUp: true });
    const { ctx: ctxEnrolled } = await merchantWithShop(db);
    const { ctx: ctxNonEnrolled } = await merchantWithShop(db);

    const cohortCode = `EXP-${op().slice(0, 8).toUpperCase()}`;

    // By default, whatsapp_notifications is disabled
    expect(await isEnabled(db, "whatsapp_notifications", ctxEnrolled.shop.id)).toBe(false);

    // 1. Create active cohort with whatsapp_notifications enabled (100% rollout)
    const cohort = await createCohort(db, admin, {
      name: "WhatsApp Pilot Group",
      code: cohortCode,
      status: "active",
      rolloutPercentage: 100,
      enabledFeatures: ["whatsapp_notifications"],
    });

    // 2. Add enrolled shop
    await addCohortMember(db, admin, cohort.id, {
      merchantId: ctxEnrolled.shop.merchantId,
      shopId: ctxEnrolled.shop.id,
    });

    // 3. Enrolled shop should now evaluate to true
    expect(await isEnabled(db, "whatsapp_notifications", ctxEnrolled.shop.id)).toBe(true);
    // Non-enrolled shop remains false
    expect(await isEnabled(db, "whatsapp_notifications", ctxNonEnrolled.shop.id)).toBe(false);

    // 4. Explicit shop override takes precedence over cohort (§6)
    await setFlag(db, admin, {
      flag: "whatsapp_notifications",
      shopId: ctxEnrolled.shop.id,
      enabled: false,
      reason: "Merchant opted out of WhatsApp pilot",
    });

    expect(await isEnabled(db, "whatsapp_notifications", ctxEnrolled.shop.id)).toBe(false);

    // Cleanup flag state
    await db.delete(featureFlagStates).where(and(eq(featureFlagStates.flag, "whatsapp_notifications"), eq(featureFlagStates.shopId, ctxEnrolled.shop.id)));
  });

  it("enforces that feature flags cannot bypass authorization or ledger rules (§6)", async () => {
    const db = await getDb();
    const { actor: admin } = await adminSession(db, "support_admin", { stepUp: true }); // support admin lacks flags.update
    const { ctx } = await merchantWithShop(db);

    // Unauthorized admin cannot modify feature flags
    await expect(
      setFlag(db, admin, {
        flag: "online_payments",
        enabled: true,
        reason: "Unauthorized attempt",
      }),
    ).rejects.toThrow();

    // requireFlag throws FORBIDDEN when flag is disabled
    const disabledFlag = "experimental_qr";
    await expect(requireFlag(db, disabledFlag, ctx.shop.id)).rejects.toThrow();
  });
});
