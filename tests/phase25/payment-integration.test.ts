import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import { customerAccounts, ledgerTransactions, paymentAttempts, paymentRefunds, paymentWebhooks, payments } from "@/server/db/schema";
import { setPaymentProviderForTests } from "@/integrations/payments/provider";
import { PayzoneProvider, signPayzoneWebhook } from "@/integrations/payments/payzone";
import {
  canTransitionPayment,
  getMyPayment,
  handlePaymentWebhook,
  initiatePayment,
  PAYMENT_TRANSITIONS,
  reconcilePayments,
  recoverUnpostedPayments,
  refundPayment,
  retryPayment,
} from "@/server/domain/payments";
import { postCredit, recordPayment } from "@/server/domain/ledger";
import { AppError } from "@/server/errors";
import { actorFor, adminSession, customerIn, freshDb, merchantWithShop, nextPhone, op, staffOf } from "../helpers";

/**
 * Phase 25: Comprehensive Moroccan Payment Gateway Integration Test Suite.
 *
 * Verifies Payzone adapter, payment state machine, server-side cryptographic
 * webhook verification (HMAC-SHA256), replay protections, financial domain boundaries,
 * ledger posting idempotency, refund reversibility, and reconciliation diagnostics.
 */

const TEST_SECRET = "payzone_test_webhook_secret_key_987654321";
let db: Db;
let payzone: PayzoneProvider;

beforeEach(async () => {
  db = await freshDb();
  PayzoneProvider.resetMockStore();
  payzone = new PayzoneProvider({
    merchantId: "TEST_KREDI_MERCHANT",
    secretKey: TEST_SECRET,
    webhookSecret: TEST_SECRET,
    testMode: true,
  });
  setPaymentProviderForTests(payzone);
});

afterEach(() => {
  setPaymentProviderForTests(undefined);
  PayzoneProvider.resetMockStore();
});

const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
    return "OK";
  } catch (e) {
    return e instanceof AppError ? e.code : String(e);
  }
};

/** Test world setup helper: creates merchant, customer, initial credit, and actor. */
async function createWorld(shopName = "Shop Maarif", balanceMinor = 50_000) {
  const m = await merchantWithShop(db, shopName, null);
  const phone = nextPhone();
  const account = await customerIn(db, m.ctx, { phone, name: "Tariq" });
  if (balanceMinor > 0) {
    await postCredit(db, m.ctx, account.id, {
      amountMinor: balanceMinor,
      operationId: op(),
      overrideLimit: false,
      notify: false,
    });
  }
  const customer = await actorFor(db, phone);
  return { m, account, customer, phone };
}

describe("Phase 25: Unit Tests — State Machine, Validation & Adapter", () => {
  it("enforces explicit payment state transitions server-side", () => {
    expect(canTransitionPayment("initiated", "pending")).toBe(true);
    expect(canTransitionPayment("pending", "processing")).toBe(true);
    expect(canTransitionPayment("processing", "succeeded")).toBe(true);
    expect(canTransitionPayment("succeeded", "refunded")).toBe(true);

    // Illegal transitions rejected
    expect(canTransitionPayment("failed", "cancelled")).toBe(false);
    expect(canTransitionPayment("succeeded", "pending")).toBe(false);
    expect(canTransitionPayment("succeeded", "failed")).toBe(false);
    expect(canTransitionPayment("refunded", "succeeded")).toBe(false);
    expect(canTransitionPayment("cancelled", "processing")).toBe(false);
    expect(PAYMENT_TRANSITIONS.refunded).toHaveLength(0);
  });

  it("validates currency (MAD) and positive integer amounts in Payzone adapter", async () => {
    await expect(
      payzone.createPayment({
        idempotencyKey: "bad_currency",
        amountMinor: 1000,
        currency: "EUR" as any,
        description: "Test",
        returnUrl: "https://kredi.ma/return",
        expiresAt: new Date(Date.now() + 60000),
      })
    ).rejects.toThrow(/Payzone only accepts MAD currency/);

    await expect(
      payzone.createPayment({
        idempotencyKey: "zero_amount",
        amountMinor: 0,
        currency: "MAD",
        description: "Test",
        returnUrl: "https://kredi.ma/return",
        expiresAt: new Date(Date.now() + 60000),
      })
    ).rejects.toThrow(/Invalid payment amount/);

    await expect(
      payzone.createPayment({
        idempotencyKey: "negative_amount",
        amountMinor: -500,
        currency: "MAD",
        description: "Test",
        returnUrl: "https://kredi.ma/return",
        expiresAt: new Date(Date.now() + 60000),
      })
    ).rejects.toThrow(/Invalid payment amount/);
  });

  it("Payzone adapter returns valid checkout URL and reference", async () => {
    const res = await payzone.createPayment({
      idempotencyKey: "valid_checkout_1",
      amountMinor: 25000,
      currency: "MAD",
      description: "Test Order",
      returnUrl: "https://kredi.ma/c/return",
      expiresAt: new Date(Date.now() + 60000),
    });

    expect(res.reference).toMatch(/^PZ_/);
    expect(res.checkoutUrl).toContain(res.reference);
    expect(res.status).toBe("pending");

    const truth = await payzone.getPayment(res.reference);
    expect(truth).not.toBeNull();
    expect(truth?.amountMinor).toBe(25000);
    expect(truth?.currency).toBe("MAD");
    expect(truth?.status).toBe("pending");
  });
});

describe("Phase 25: Integration Tests — Checkout Initiation & Webhook Verification", () => {
  it("executes complete lifecycle: initiate -> signed webhook -> server verification -> ledger post", async () => {
    const w = await createWorld("Shop Hay Riad", 50000);

    // 1. Customer initiates digital payment for 200.00 MAD
    const view = await initiatePayment(db, w.customer, {
      accountId: w.account.id,
      amountMinor: 20000,
      idempotencyKey: "init_e2e_1",
    });

    expect(view.status).toBe("pending");
    expect(view.amountMinor).toBe(20000);
    expect(view.currency).toBe("MAD");
    expect(view.provider).toBe("payzone");
    expect(view.checkoutUrl).toContain("PZ_");

    // Ledger balance has NOT changed yet (Domain C does not prematurely touch Domain A)
    const [acctPre] = await db.select().from(customerAccounts).where(eq(customerAccounts.id, w.account.id));
    expect(acctPre?.balanceMinor).toBe(50000);

    // Get the provider reference
    const [paymentRow] = await db.select().from(payments).where(eq(payments.id, view.id));
    const providerRef = paymentRow!.providerReference!;
    expect(providerRef).toBeTruthy();

    // Simulate customer completing 3D-Secure payment at Payzone
    PayzoneProvider.simulateStatus(providerRef, "succeeded");

    // 2. Webhook arrives from Payzone
    const webhookBody = JSON.stringify({
      eventId: `EV_${op()}`,
      reference: providerRef,
      status: "succeeded",
      amountMinor: 20000,
      currency: "MAD",
      occurredAt: new Date().toISOString(),
    });

    const signature = signPayzoneWebhook(webhookBody, TEST_SECRET);
    const headers = new Headers({ "x-payzone-signature": signature });

    const hookRes = await handlePaymentWebhook(db, payzone, webhookBody, headers);
    expect(hookRes.outcome).toBe("accepted");
    expect(hookRes.status).toBe(200);

    // 3. Verify Payment transitioned to succeeded and ledger posted
    const [paymentPost] = await db.select().from(payments).where(eq(payments.id, view.id));
    expect(paymentPost?.status).toBe("succeeded");
    expect(paymentPost?.ledgerStatus).toBe("posted");
    expect(paymentPost?.ledgerTransactionId).toBeTruthy();

    // 4. Verify Customer account balance updated cleanly in Domain A
    const [acctPost] = await db.select().from(customerAccounts).where(eq(customerAccounts.id, w.account.id));
    expect(acctPost?.balanceMinor).toBe(30000); // 500.00 - 200.00 = 300.00 MAD

    // 5. Verify exactly one ledger transaction was posted
    const txRows = await db.select().from(ledgerTransactions).where(eq(ledgerTransactions.accountId, w.account.id));
    expect(txRows.length).toBe(2); // Initial credit + 1 payment
    const paymentTx = txRows.find((t) => t.type === "payment");
    expect(paymentTx?.amountMinor).toBe(20000);
    expect(paymentTx?.source).toBe("payment_provider");
    expect(paymentTx?.clientOperationId).toBe(view.id);
  });

  it("handles payment retry with new attempt on same payment entity", async () => {
    const w = await createWorld("Shop Agdal", 40000);

    const p1 = await initiatePayment(db, w.customer, {
      accountId: w.account.id,
      amountMinor: 15000,
      idempotencyKey: "retry_test_1",
    });

    // Simulate first attempt failed at gateway
    const [row1] = await db.select().from(payments).where(eq(payments.id, p1.id));
    const ref1 = row1!.providerReference!;
    PayzoneProvider.simulateStatus(ref1, "failed");

    const hookBody = JSON.stringify({
      eventId: `EV_${op()}`,
      reference: ref1,
      status: "failed",
      amountMinor: 15000,
      currency: "MAD",
    });
    const headers = new Headers({ "x-payzone-signature": signPayzoneWebhook(hookBody, TEST_SECRET) });
    await handlePaymentWebhook(db, payzone, hookBody, headers);

    const [failedRow] = await db.select().from(payments).where(eq(payments.id, p1.id));
    expect(failedRow?.status).toBe("failed");

    // Retry payment (attempt #2)
    const retried = await retryPayment(db, w.customer, p1.id);
    expect(retried.id).toBe(p1.id); // Same payment entity!
    expect(retried.status).toBe("pending");
    expect(retried.attempts).toBe(2);

    // Verify 2 attempt rows exist
    const attempts = await db.select().from(paymentAttempts).where(eq(paymentAttempts.paymentId, p1.id));
    expect(attempts.length).toBe(2);
  });

  it("recovers unposted payments after partial worker failure", async () => {
    const w = await createWorld("Shop Maarif", 30000);

    const view = await initiatePayment(db, w.customer, {
      accountId: w.account.id,
      amountMinor: 10000,
      idempotencyKey: "recovery_test_1",
    });

    const [row] = await db.select().from(payments).where(eq(payments.id, view.id));
    const ref = row!.providerReference!;

    // Provider confirmed payment, but simulate process died before postToLedger
    PayzoneProvider.simulateStatus(ref, "succeeded");
    await db
      .update(payments)
      .set({
        status: "succeeded",
        ledgerStatus: "not_posted",
        updatedAt: new Date(Date.now() - 300_000), // 5 minutes ago
      })
      .where(eq(payments.id, view.id));

    // Run recovery job
    const recoveryResult = await recoverUnpostedPayments(db, { olderThanMs: 60_000 });
    expect(recoveryResult.recovered).toBe(1);

    // Verify ledger posted cleanly
    const [recoveredRow] = await db.select().from(payments).where(eq(payments.id, view.id));
    expect(recoveredRow?.ledgerStatus).toBe("posted");
    expect(recoveredRow?.ledgerTransactionId).toBeTruthy();

    const [acct] = await db.select().from(customerAccounts).where(eq(customerAccounts.id, w.account.id));
    expect(acct?.balanceMinor).toBe(20000); // 300.00 - 100.00 = 200.00 MAD
  });
});

describe("Phase 25: Security & Vulnerability Tests", () => {
  it("rejects forged webhook signatures with HTTP 401", async () => {
    const body = JSON.stringify({
      eventId: "ev_forged",
      reference: "PZ_fake_ref",
      status: "succeeded",
      amountMinor: 10000,
      currency: "MAD",
    });

    const fakeHeaders = new Headers({
      "x-payzone-signature": "t=1728511200,v1=bad_hex_hash_0123456789abcdef",
    });

    const res = await handlePaymentWebhook(db, payzone, body, fakeHeaders);
    expect(res.status).toBe(401);
    expect(res.outcome).toBe("rejected");
    expect(res.reason).toBe("bad_signature");

    // Webhook recorded as rejected
    const [hook] = await db.select().from(paymentWebhooks).where(eq(paymentWebhooks.rejectReason, "bad_signature"));
    expect(hook?.signatureValid).toBe(false);
  });

  it("rejects stale/replayed webhook timestamps with HTTP 401", async () => {
    const body = JSON.stringify({
      eventId: "ev_stale",
      reference: "PZ_stale_ref",
      status: "succeeded",
      amountMinor: 10000,
      currency: "MAD",
    });

    // 10 minutes in the past
    const staleTime = new Date(Date.now() - 600 * 1000);
    const staleSignature = signPayzoneWebhook(body, TEST_SECRET, staleTime);
    const headers = new Headers({ "x-payzone-signature": staleSignature });

    const res = await handlePaymentWebhook(db, payzone, body, headers);
    expect(res.status).toBe(401);
    expect(res.outcome).toBe("rejected");
    expect(res.reason).toBe("stale");
  });

  it("rejects malformed webhook bodies with HTTP 400", async () => {
    const body = "not_valid_json_payload";
    const signature = signPayzoneWebhook(body, TEST_SECRET);
    const headers = new Headers({ "x-payzone-signature": signature });

    const res = await handlePaymentWebhook(db, payzone, body, headers);
    expect(res.status).toBe(400);
    expect(res.outcome).toBe("rejected");
    expect(res.reason).toBe("malformed");
  });

  it("enforces tenant isolation and prevents IDOR on payment queries", async () => {
    const w1 = await createWorld("Shop 1", 20000);
    const w2 = await createWorld("Shop 2", 20000);

    const p = await initiatePayment(db, w1.customer, {
      accountId: w1.account.id,
      amountMinor: 10000,
      idempotencyKey: "idor_test_1",
    });

    // Customer 1 can view own payment
    const ownView = await getMyPayment(db, w1.customer, p.id);
    expect(ownView.id).toBe(p.id);

    // Customer 2 querying Customer 1's payment is rejected with NOT_FOUND (no IDOR existence leak)
    await expect(getMyPayment(db, w2.customer, p.id)).rejects.toThrow();

    // Staff of Shop 2 attempting to refund Shop 1's payment is rejected
    const staff2 = await staffOf(db, w2.m.ctx, "staff");
    await expect(refundPayment(db, staff2, p.id)).rejects.toThrow();
  });

  it("blocks amount tampering and client tampering attempts", async () => {
    const w = await createWorld("Shop Gueliz", 10000);

    // Client requests 150.00 MAD (exceeds balance of 100.00 MAD) -> rejected
    expect(
      await codeOf(
        initiatePayment(db, w.customer, {
          accountId: w.account.id,
          amountMinor: 15000,
          idempotencyKey: "tamper_1",
        })
      )
    ).toBe("AMOUNT_EXCEEDS_BALANCE");
  });
});

describe("Phase 25: Financial Integrity & Reconciliation Tests", () => {
  it("deduplicates concurrent duplicate webhooks without double posting", async () => {
    const w = await createWorld("Shop Medina", 50000);

    const view = await initiatePayment(db, w.customer, {
      accountId: w.account.id,
      amountMinor: 20000,
      idempotencyKey: "dedupe_storm_1",
    });

    const [row] = await db.select().from(payments).where(eq(payments.id, view.id));
    const ref = row!.providerReference!;
    PayzoneProvider.simulateStatus(ref, "succeeded");

    const webhookBody = JSON.stringify({
      eventId: "EV_UNIQUE_EVENT_100",
      reference: ref,
      status: "succeeded",
      amountMinor: 20000,
      currency: "MAD",
    });
    const headers = new Headers({ "x-payzone-signature": signPayzoneWebhook(webhookBody, TEST_SECRET) });

    // Send 10 identical webhooks concurrently
    const results = await Promise.all(
      Array.from({ length: 10 }).map(() => handlePaymentWebhook(db, payzone, webhookBody, headers))
    );

    const accepted = results.filter((r) => r.outcome === "accepted");
    const duplicates = results.filter((r) => r.outcome === "duplicate");

    expect(accepted.length).toBe(1);
    expect(duplicates.length).toBe(9);

    // Assert customer balance decremented exactly once!
    const [acct] = await db.select().from(customerAccounts).where(eq(customerAccounts.id, w.account.id));
    expect(acct?.balanceMinor).toBe(30000); // 500 - 200 = 300 MAD
  });

  it("does not force payment into ledger if customer paid cash meanwhile", async () => {
    const w = await createWorld("Shop Oasis", 20000);

    // Customer initiates online payment for 200.00 MAD
    const view = await initiatePayment(db, w.customer, {
      accountId: w.account.id,
      amountMinor: 20000,
      idempotencyKey: "cash_race_1",
    });

    const [row] = await db.select().from(payments).where(eq(payments.id, view.id));
    const ref = row!.providerReference!;

    // Meanwhile, customer hands cash to merchant at the counter!
    await recordPayment(db, w.m.ctx, w.account.id, { amountMinor: 20000, method: "cash", operationId: op(), notify: false });

    // Customer account balance is now 0.00 MAD
    const [acctCash] = await db.select().from(customerAccounts).where(eq(customerAccounts.id, w.account.id));
    expect(acctCash?.balanceMinor).toBe(0);

    // Now, Payzone webhook arrives for the 200.00 MAD online payment
    PayzoneProvider.simulateStatus(ref, "succeeded");
    const webhookBody = JSON.stringify({
      eventId: `EV_${op()}`,
      reference: ref,
      status: "succeeded",
      amountMinor: 20000,
      currency: "MAD",
    });
    const headers = new Headers({ "x-payzone-signature": signPayzoneWebhook(webhookBody, TEST_SECRET) });

    await handlePaymentWebhook(db, payzone, webhookBody, headers);

    // Invariant: Balance was NOT forced negative!
    const [acctFinal] = await db.select().from(customerAccounts).where(eq(customerAccounts.id, w.account.id));
    expect(acctFinal?.balanceMinor).toBe(0);

    // Payment is flagged for review so merchant can issue an authorized refund
    const [paymentFinal] = await db.select().from(payments).where(eq(payments.id, view.id));
    expect(paymentFinal?.status).toBe("succeeded");
    expect(paymentFinal?.ledgerStatus).toBe("needs_review");
    expect(paymentFinal?.reviewReason).toContain("ledger_refused:AMOUNT_EXCEEDS_BALANCE");
  });

  it("handles owner refund with Payzone provider refund and linked ledger reversal", async () => {
    const w = await createWorld("Shop Hassan", 50000);

    // Payment for 200.00 MAD
    const view = await initiatePayment(db, w.customer, {
      accountId: w.account.id,
      amountMinor: 20000,
      idempotencyKey: "refund_test_1",
    });

    const [row] = await db.select().from(payments).where(eq(payments.id, view.id));
    const ref = row!.providerReference!;
    PayzoneProvider.simulateStatus(ref, "succeeded");

    const webhookBody = JSON.stringify({
      eventId: `EV_${op()}`,
      reference: ref,
      status: "succeeded",
      amountMinor: 20000,
      currency: "MAD",
    });
    await handlePaymentWebhook(db, payzone, webhookBody, new Headers({ "x-payzone-signature": signPayzoneWebhook(webhookBody, TEST_SECRET) }));

    // Customer balance is now 300.00 MAD
    const [acctPaid] = await db.select().from(customerAccounts).where(eq(customerAccounts.id, w.account.id));
    expect(acctPaid?.balanceMinor).toBe(30000);

    // Merchant Owner refunds the payment
    const refundResult = await refundPayment(db, w.m.ctx, view.id);
    expect(refundResult.status).toBe("succeeded");
    expect(refundResult.reversalTransactionId).toBeTruthy();

    // Payment updated to refunded
    const [paymentRefunded] = await db.select().from(payments).where(eq(payments.id, view.id));
    expect(paymentRefunded?.status).toBe("refunded");
    expect(paymentRefunded?.refundedMinor).toBe(20000);

    // Ledger balance restored: customer owes 500.00 MAD again
    const [acctRestored] = await db.select().from(customerAccounts).where(eq(customerAccounts.id, w.account.id));
    expect(acctRestored?.balanceMinor).toBe(50000);

    // A second refund on the already-refunded payment is rejected
    expect(await codeOf(refundPayment(db, w.m.ctx, view.id))).toBe("PAYMENT_INVALID_STATE");
  });

  it("reconciliation identifies matches and detects injected discrepancies", async () => {
    const w = await createWorld("Shop Tanger", 30000);

    const view = await initiatePayment(db, w.customer, {
      accountId: w.account.id,
      amountMinor: 10000,
      idempotencyKey: "reconcile_test_1",
    });

    const [row] = await db.select().from(payments).where(eq(payments.id, view.id));
    const ref = row!.providerReference!;
    PayzoneProvider.simulateStatus(ref, "succeeded");

    const hookBody = JSON.stringify({
      eventId: `EV_${op()}`,
      reference: ref,
      status: "succeeded",
      amountMinor: 10000,
      currency: "MAD",
    });
    await handlePaymentWebhook(db, payzone, hookBody, new Headers({ "x-payzone-signature": signPayzoneWebhook(hookBody, TEST_SECRET) }));

    const admin = await adminSession(db, "platform_owner");

    // Clean reconciliation run
    const cleanRun = await reconcilePayments(db, admin.actor, { shopId: w.m.ctx.shop.id });
    expect(cleanRun.mismatches.length).toBe(0);

    // Inject discrepancy: simulate provider reports pending while KREDI has succeeded
    PayzoneProvider.simulateStatus(ref, "pending");

    const dirtyRun = await reconcilePayments(db, admin.actor, { shopId: w.m.ctx.shop.id });
    expect(dirtyRun.mismatches.length).toBeGreaterThan(0);
    const mismatch = dirtyRun.mismatches.find((mm) => mm.paymentId === view.id);
    expect(mismatch?.kind).toBe("provider_status");
  });
});
