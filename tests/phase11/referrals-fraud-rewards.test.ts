import { beforeAll, describe, expect, it } from "vitest";
import { getDb } from "@/server/db/client";
import { adminSession, customerIn, merchantWithShop, op } from "../helpers";
import {
  getOrCreateMerchantReferralCode,
  recordReferralAttribution,
  evaluateReferralQualification,
  distributeReferralReward,
  getMerchantReferralStats,
} from "@/server/growth/referrals";
import { ledgerSum, postCredit, recordPayment } from "@/server/domain/ledger";

describe("Phase 11: Referral System, Anti-Fraud & Reward Integrity (§16–§20, §46–§47, §56)", () => {
  // Create and migrate the in-memory database under the hook timeout, not inside the first test.
  beforeAll(async () => {
    await getDb();
  });

  it("generates deterministic referral code and QR payloads for merchants (§16, §46, §47)", async () => {
    const db = await getDb();
    const { ctx } = await merchantWithShop(db, "Ref Origin Shop " + op().slice(0, 6));

    const refInfo = await getOrCreateMerchantReferralCode(db, ctx.shop.merchantId);
    expect(refInfo.code).toMatch(/^KREDI-[A-Z0-9]{6}$/);
    expect(refInfo.qrPayload).toBeDefined();
    expect(refInfo.qrPayload).toContain(refInfo.code);
    expect(refInfo.shareUrl).toContain(refInfo.code);

    // Calling again returns the exact same code (idempotent)
    const refInfoAgain = await getOrCreateMerchantReferralCode(db, ctx.shop.merchantId);
    expect(refInfoAgain.code).toBe(refInfo.code);
  });

  it("prevents self-referrals and detects duplicate attribution fraud (§18)", async () => {
    const db = await getDb();
    const { ctx: ctxA } = await merchantWithShop(db, "Ref A " + op().slice(0, 6));
    const { ctx: ctxB } = await merchantWithShop(db, "Ref B " + op().slice(0, 6));

    const codeA = (await getOrCreateMerchantReferralCode(db, ctxA.shop.merchantId)).code;

    // 1. Self-referral attempt -> must fail
    await expect(
      recordReferralAttribution(db, {
        referralCode: codeA,
        referredMerchantId: ctxA.shop.merchantId,
        channel: "share_link",
      })
    ).rejects.toThrow("Cannot refer your own shop");

    // 2. Legitimate attribution to Merchant B -> succeeds
    const attrB = await recordReferralAttribution(db, {
      referralCode: codeA,
      referredMerchantId: ctxB.shop.merchantId,
      channel: "whatsapp",
    });
    expect(attrB.status).toBe("SIGNED_UP");
    expect(attrB.referringMerchantId).toBe(ctxA.shop.merchantId);
    expect(attrB.referredMerchantId).toBe(ctxB.shop.merchantId);

    // 3. Duplicate attribution of Merchant B -> must fail
    await expect(
      recordReferralAttribution(db, {
        referralCode: codeA,
        referredMerchantId: ctxB.shop.merchantId,
        channel: "sms",
      })
    ).rejects.toThrow("Merchant has already been attributed to a referral");
  });

  it("detects and blocks referral loops (A -> B -> A) (§18)", async () => {
    const db = await getDb();
    const { ctx: ctxA } = await merchantWithShop(db, "Loop A " + op().slice(0, 6));
    const { ctx: ctxB } = await merchantWithShop(db, "Loop B " + op().slice(0, 6));

    const codeA = (await getOrCreateMerchantReferralCode(db, ctxA.shop.merchantId)).code;
    const codeB = (await getOrCreateMerchantReferralCode(db, ctxB.shop.merchantId)).code;

    // A attributes B
    await recordReferralAttribution(db, {
      referralCode: codeA,
      referredMerchantId: ctxB.shop.merchantId,
      channel: "qr",
    });

    // B now tries to attribute A -> referral loop!
    await expect(
      recordReferralAttribution(db, {
        referralCode: codeB,
        referredMerchantId: ctxA.shop.merchantId,
        channel: "qr",
      })
    ).rejects.toThrow("Referral loop detected");
  });

  it("qualifies referrals only upon true 6-milestone merchant activation (§16, §17)", async () => {
    const db = await getDb();
    const { ctx: ctxA } = await merchantWithShop(db, "Qual Ref A " + op().slice(0, 6));
    const { ctx: ctxB } = await merchantWithShop(db, "Qual Ref B " + op().slice(0, 6));

    const codeA = (await getOrCreateMerchantReferralCode(db, ctxA.shop.merchantId)).code;
    const ref = await recordReferralAttribution(db, {
      referralCode: codeA,
      referredMerchantId: ctxB.shop.merchantId,
      channel: "share_link",
    });

    // 1. Merchant B has not completed transactions yet -> qualification must fail
    const unqual = await evaluateReferralQualification(db, ref.id);
    expect(unqual.qualified).toBe(false);
    expect(unqual.reasons.length).toBeGreaterThan(0);

    // 2. Complete Merchant B activation (create customer + credit + repayment)
    const custB = await customerIn(db, ctxB);
    await postCredit(db, ctxB, custB.id, {
      amountMinor: 5000,
      operationId: op(),
      overrideLimit: false,
      notify: false,
    });
    await recordPayment(db, ctxB, custB.id, {
      amountMinor: 5000,
      operationId: op(),
      method: "cash",
      notify: false,
    });

    // 3. Re-evaluate qualification -> now true!
    const qual = await evaluateReferralQualification(db, ref.id);
    expect(qual.qualified).toBe(true);
    expect(qual.referral.status).toBe("QUALIFIED");
  });

  it("distributes auditable rewards without corrupting financial ledgers (§19, §20, §56, §62)", async () => {
    const db = await getDb();
    const { actor: admin } = await adminSession(db, "platform_owner", { stepUp: true });
    const { ctx: ctxA } = await merchantWithShop(db, "Reward A " + op().slice(0, 6));
    const { ctx: ctxB } = await merchantWithShop(db, "Reward B " + op().slice(0, 6));

    const codeA = (await getOrCreateMerchantReferralCode(db, ctxA.shop.merchantId)).code;
    const ref = await recordReferralAttribution(db, {
      referralCode: codeA,
      referredMerchantId: ctxB.shop.merchantId,
      channel: "whatsapp",
    });

    // Customer in shop A before reward
    const custA = await customerIn(db, ctxA);
    const balanceBefore = await ledgerSum(db, custA.id);
    expect(balanceBefore).toBe(0);

    // Activate B
    const custB = await customerIn(db, ctxB);
    await postCredit(db, ctxB, custB.id, {
      amountMinor: 3000,
      operationId: op(),
      overrideLimit: false,
      notify: false,
    });
    await recordPayment(db, ctxB, custB.id, {
      amountMinor: 3000,
      operationId: op(),
      method: "cash",
      notify: false,
    });

    await evaluateReferralQualification(db, ref.id);

    // Distribute commercial subscription reward
    const rewardRes = await distributeReferralReward(db, {
      referralId: ref.id,
      rewardType: "subscription_credit",
      rewardValueMinor: 10000, // 100 MAD subscription credit
      adminActorId: admin.userId,
      reason: "Successful merchant activation referral",
    });

    expect(rewardRes.status).toBe("REWARDED");
    expect(rewardRes.rewardType).toBe("subscription_credit");
    expect(rewardRes.rewardValueMinor).toBe(10000);

    // Invariant Verification: Ledger balances must remain 100% untampered
    const balanceAfter = await ledgerSum(db, custA.id);
    expect(balanceAfter).toBe(0);

    // Merchant A referral stats
    const stats = await getMerchantReferralStats(db, ctxA.shop.merchantId);
    expect(stats.totalReferrals).toBe(1);
    expect(stats.qualifiedReferrals).toBe(1);
    expect(stats.rewardedReferrals).toBe(1);
  });
});
