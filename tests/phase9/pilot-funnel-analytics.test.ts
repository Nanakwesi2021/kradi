import { beforeAll, describe, expect, it } from "vitest";
import { getDb } from "@/server/db/client";
import { adminSession, customerIn, merchantWithShop, op } from "../helpers";
import { getAuthoritativeFinancialMetrics, getMerchantActivation, getMerchantFunnel } from "@/server/analytics/activation";
import { postCredit, recordPayment } from "@/server/domain/ledger";
import { sanitizeProps, track } from "@/server/domain/analytics";
import { productEvents } from "@/server/db/schema";
import { desc, eq } from "drizzle-orm";

describe("Phase 9: Pilot Funnel & Privacy-Conscious Analytics (§8, §10, §11, §13)", () => {
  // Create and migrate the in-memory database under the hook timeout, not inside the first test.
  beforeAll(async () => {
    await getDb();
  });

  it("tracks merchant activation progression across operational milestones (§8)", async () => {
    const db = await getDb();
    const { ctx } = await merchantWithShop(db);

    // Initial state: shop is configured, but no customer yet
    const initial = await getMerchantActivation(db, ctx.shop.id);
    expect(initial.milestones.accountCreated).toBe(true);
    expect(initial.milestones.shopConfigured).toBe(true);
    expect(initial.milestones.firstCustomerCreated).toBe(false);
    expect(initial.milestones.firstCreditPosted).toBe(false);
    expect(initial.isFullyActivated).toBe(false);

    // Step 1: Create a customer
    const cust = await customerIn(db, ctx);
    const afterCust = await getMerchantActivation(db, ctx.shop.id);
    expect(afterCust.milestones.firstCustomerCreated).toBe(true);
    expect(afterCust.milestones.firstCreditPosted).toBe(false);

    // Step 2: Post credit
    await postCredit(db, ctx, cust.id, {
      amountMinor: 35_000,
      operationId: op(),
      overrideLimit: false,
      notify: false,
    });
    const afterCredit = await getMerchantActivation(db, ctx.shop.id);
    expect(afterCredit.milestones.firstCreditPosted).toBe(true);
    expect(afterCredit.milestones.firstPaymentPosted).toBe(false);

    // Step 3: Record payment
    await recordPayment(db, ctx, cust.id, {
      amountMinor: 15_000,
      method: "cash",
      operationId: op(),
      notify: false,
    });
    const afterPayment = await getMerchantActivation(db, ctx.shop.id);
    expect(afterPayment.milestones.firstPaymentPosted).toBe(true);
    expect(afterPayment.completionPercentage).toBeGreaterThanOrEqual(66);
  });

  it("calculates funnel metrics and verifies authoritative financial ledger derivation (§11, §13)", async () => {
    const db = await getDb();
    const { actor: admin } = await adminSession(db, "analytics_admin", { stepUp: true });
    const { ctx } = await merchantWithShop(db);
    const cust = await customerIn(db, ctx);

    // Record transactions
    await postCredit(db, ctx, cust.id, {
      amountMinor: 50_000,
      operationId: op(),
      overrideLimit: false,
      notify: false,
    });
    await recordPayment(db, ctx, cust.id, {
      amountMinor: 20_000,
      method: "cash",
      operationId: op(),
      notify: false,
    });

    // 1. Funnel calculation
    const funnel = await getMerchantFunnel(db, admin);
    expect(funnel.totalMerchants).toBeGreaterThanOrEqual(1);
    expect(funnel.withShop).toBeGreaterThanOrEqual(1);

    // 2. Authoritative financial metrics calculated exclusively from ledger transactions
    const financial = await getAuthoritativeFinancialMetrics(db, admin, ctx.shop.id);
    expect(financial.totalCreditMinor).toBe(50_000);
    expect(financial.totalPaymentsMinor).toBe(20_000);
    expect(financial.outstandingBalanceMinor).toBe(30_000); // 500 - 200 = 300 MAD
    expect(financial.totalTransactionsCount).toBe(2);
  });

  it("strictly enforces privacy on product analytics telemetry (§10, §30)", async () => {
    const db = await getDb();
    const { ctx } = await merchantWithShop(db);

    // Attempt to pass sensitive financial data, passwords, and PII into track
    const maliciousPayload = {
      channel: "sms",
      attempts: 1,
      // The following sensitive keys MUST be dropped by sanitizeProps
      phone: "+212661234567",
      password: "secretPassword123",
      otp: "123456",
      token: "secret_session_token",
      amountMinor: 50000,
      customerName: "Mohamed Benali",
      notes: "Private merchant customer note",
    };

    const sanitized = sanitizeProps(maliciousPayload);
    expect(sanitized.channel).toBe("sms");
    expect(sanitized.attempts).toBe(1);
    expect((sanitized as Record<string, unknown>).phone).toBeUndefined();
    expect((sanitized as Record<string, unknown>).password).toBeUndefined();
    expect((sanitized as Record<string, unknown>).otp).toBeUndefined();
    expect((sanitized as Record<string, unknown>).token).toBeUndefined();
    expect((sanitized as Record<string, unknown>).amountMinor).toBeUndefined();
    expect((sanitized as Record<string, unknown>).customerName).toBeUndefined();

    // Verify track writes only sanitized data to productEvents
    await track(db, "notification_sent", { shop: { id: ctx.shop.id } }, maliciousPayload);

    const [loggedEvent] = await db
      .select()
      .from(productEvents)
      .where(eq(productEvents.shopId, ctx.shop.id))
      .orderBy(desc(productEvents.createdAt))
      .limit(1);

    expect(loggedEvent).toBeDefined();
    const storedProps = loggedEvent!.props as Record<string, unknown>;
    expect(storedProps.phone).toBeUndefined();
    expect(storedProps.password).toBeUndefined();
    expect(storedProps.otp).toBeUndefined();
    expect(storedProps.amountMinor).toBeUndefined();
  });
});
