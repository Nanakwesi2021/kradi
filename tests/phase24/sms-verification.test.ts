import { beforeEach, describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import {
  calculateSmsSegments,
  checkAndRecordOtpRateLimits,
  DevOutboxProvider,
  getSmsProvider,
  InfobipSmsProvider,
  SandboxSmsProvider,
  setSmsProviderForTests,
  TwilioSmsProvider,
} from "@/integrations/sms/provider";
import {
  formatPhoneDisplay,
  isE164MoroccanMobile,
  maskPhone,
  normalizeMoroccanMobile,
} from "@/lib/phone";
import { requestOtp, verifyOtp } from "@/server/auth/service";
import { devOutbox, ledgerTransactions, notifications, otpChallenges } from "@/server/db/schema";
import { recordDeliveryReceipt } from "@/server/domain/notifications";
import { renderTemplate } from "@/notifications/templates";
import { POST as smsWebhookRoute } from "@/app/api/webhooks/sms/route";
import { call, customerIn, freshDb, merchantWithShop, nextPhone, op } from "../helpers";
import { postCredit } from "@/server/domain/ledger";

let db: Db;

beforeEach(async () => {
  db = await freshDb();
  setSmsProviderForTests(undefined);
  delete process.env.SMS_KILL_SWITCH;
  delete process.env.SMS_ENABLED;
  delete process.env.SMS_WEBHOOK_SECRET;
});

describe("Phase 24: Moroccan Phone Normalization", () => {
  it("normalizes valid Moroccan mobile numbers from various input formats to E.164", () => {
    expect(normalizeMoroccanMobile("0661982214")).toBe("+212661982214");
    expect(normalizeMoroccanMobile("07 12 34 56 78")).toBe("+212712345678");
    expect(normalizeMoroccanMobile("+212 661-982-214")).toBe("+212661982214");
    expect(normalizeMoroccanMobile("00212 7 12.34.56.78")).toBe("+212712345678");
    expect(normalizeMoroccanMobile("212661982214")).toBe("+212661982214");
  });

  it("strictly rejects Moroccan landlines (05...) and invalid numbers", () => {
    // Landlines in Casablanca/Rabat start with 05 - cannot receive SMS OTP
    expect(normalizeMoroccanMobile("0522123456")).toBeNull();
    expect(normalizeMoroccanMobile("+212522123456")).toBeNull();
    // Foreign numbers
    expect(normalizeMoroccanMobile("+33612345678")).toBeNull();
    expect(normalizeMoroccanMobile("+14155552671")).toBeNull();
    // Malformed or short numbers
    expect(normalizeMoroccanMobile("12345")).toBeNull();
    expect(normalizeMoroccanMobile("066198221")).toBeNull(); // 8 digits
    expect(normalizeMoroccanMobile("066198221455")).toBeNull(); // 11 digits
    expect(normalizeMoroccanMobile("invalid-phone")).toBeNull();
  });

  it("validates E.164 predicate and display formatters", () => {
    expect(isE164MoroccanMobile("+212661982214")).toBe(true);
    expect(isE164MoroccanMobile("+212712345678")).toBe(true);
    expect(isE164MoroccanMobile("+212522123456")).toBe(false);

    expect(formatPhoneDisplay("+212661982214")).toBe("06 61 98 22 14");
    expect(maskPhone("+212661982214")).toBe("06 •• •• 22 14");
  });
});

describe("Phase 24: OTP Security & Lifecycle", () => {
  it("generates cryptographic 6-digit code, hashes with HMAC, and verifies atomically", async () => {
    const phone = nextPhone();
    const sandbox = new SandboxSmsProvider();
    setSmsProviderForTests(sandbox);

    const { expiresAt } = await requestOtp(db, phone, "fr", "req_otp_test");
    expect(expiresAt.getTime()).toBeGreaterThan(Date.now());

    // 1. Verify message was received in sandbox
    const sent = sandbox.getSentMessages();
    expect(sent.length).toBe(1);
    expect(sent[0]!.to).toBe(phone);
    expect(sent[0]!.body).toMatch(/Votre code KREDI : \d{6}/);

    const code = /(\d{6})/.exec(sent[0]!.body)![1]!;

    // 2. Database stores HMAC hash, never plaintext code
    const [challenge] = await db
      .select()
      .from(otpChallenges)
      .where(eq(otpChallenges.phone, phone))
      .orderBy(desc(otpChallenges.createdAt))
      .limit(1);
    expect(challenge!.codeHash).not.toBe(code);
    expect(challenge!.codeHash.length).toBe(43); // base64url HMAC-SHA256 length
    expect(challenge!.consumedAt).toBeNull();

    // 3. Verifying with correct code succeeds and marks challenge consumed
    const verified = await verifyOtp(db, phone, code, {
      locale: "fr",
      userAgent: "TestAgent/1.0",
      requestId: "req_verify_test",
    });
    expect(verified.user.phone).toBe(phone);
    expect(verified.token).toBeDefined();

    // 4. Challenge is now consumed
    const [updated] = await db
      .select()
      .from(otpChallenges)
      .where(eq(otpChallenges.id, challenge!.id));
    expect(updated!.consumedAt).not.toBeNull();

    // 5. Single-use replay protection: attempting to reuse code throws OTP_EXPIRED
    await expect(
      verifyOtp(db, phone, code, {
        locale: "fr",
        userAgent: "TestAgent/1.0",
        requestId: "req_replay",
      }),
    ).rejects.toThrow();
  });

  it("enforces attempt lockout after 5 consecutive failed verification attempts", async () => {
    const phone = nextPhone();
    const sandbox = new SandboxSmsProvider();
    setSmsProviderForTests(sandbox);

    await requestOtp(db, phone, "en", "req_lockout_test");
    const wrongCode = "999999";

    // Attempt 1 to 4: OTP_INVALID with attemptsLeft decreasing
    for (let i = 0; i < 4; i++) {
      try {
        await verifyOtp(db, phone, wrongCode, {
          locale: "en",
          userAgent: null,
          requestId: `fail_${i}`,
        });
        expect.unreachable("should have thrown");
      } catch (e: any) {
        expect(e.code).toBe("OTP_INVALID");
        expect(e.details.attemptsLeft).toBe(4 - i);
      }
    }

    // 5th failed attempt: OTP_LOCKED
    try {
      await verifyOtp(db, phone, wrongCode, {
        locale: "en",
        userAgent: null,
        requestId: "fail_5",
      });
      expect.unreachable("should have thrown");
    } catch (e: any) {
      expect(e.code).toBe("OTP_LOCKED");
      expect(e.details.attemptsLeft).toBe(0);
    }
  });

  it("enforces 60-second resend cooldown when requested", async () => {
    const phone = nextPhone();
    const sandbox = new SandboxSmsProvider();
    setSmsProviderForTests(sandbox);

    // First request succeeds
    await requestOtp(db, phone, "fr", "req_1", { enforceCooldown: true });

    // Immediate second request within 60s cooldown is refused
    await expect(
      requestOtp(db, phone, "fr", "req_2", { enforceCooldown: true }),
    ).rejects.toThrowError(/RATE_LIMITED/);
  });

  it("enforces IP abuse rate limiting against bot floods", async () => {
    const ip = "196.12.34.56";
    const sandbox = new SandboxSmsProvider();
    setSmsProviderForTests(sandbox);

    // 10 requests from same IP across different phones are permitted
    for (let i = 0; i < 10; i++) {
      const p = nextPhone();
      await requestOtp(db, p, "fr", `req_ip_${i}`, { ip });
    }

    // 11th request from same IP is blocked
    const extraPhone = nextPhone();
    await expect(
      requestOtp(db, extraPhone, "fr", "req_ip_11", { ip }),
    ).rejects.toThrowError(/RATE_LIMITED/);
  });

  it("trips emergency kill-switch immediately when SMS_KILL_SWITCH=true", async () => {
    process.env.SMS_KILL_SWITCH = "true";
    const phone = nextPhone();

    await expect(
      requestOtp(db, phone, "fr", "req_kill_switch"),
    ).rejects.toThrowError(/SMS_UNAVAILABLE/);
  });
});

describe("Phase 24: SMS Encoding & Segmentation Catalog", () => {
  it("verifies English, French, and Moroccan Arabic OTP templates fit within 1 segment", () => {
    const sampleCode = "849201";

    const enText = renderTemplate("en", "account_access_code", { code: sampleCode });
    const frText = renderTemplate("fr", "account_access_code", { code: sampleCode });
    const arText = renderTemplate("ar", "account_access_code", { code: sampleCode });

    const enSeg = calculateSmsSegments(enText);
    expect(enSeg.encoding).toBe("GSM-7");
    expect(enSeg.segments).toBe(1);
    expect(enSeg.charCount).toBeLessThanOrEqual(160);

    // French contains 'ê' (circumflex) which is not in standard GSM-7 table,
    // causing carriers to fall back to UCS-2 (70 chars max). At 77 chars, it requires 2 segments.
    const frSeg = calculateSmsSegments(frText);
    expect(frSeg.encoding).toBe("UCS-2");
    expect(frSeg.charCount).toBe(78);
    expect(frSeg.segments).toBe(2);

    // Arabic uses UCS-2 (max 70 chars for single message)
    const arSeg = calculateSmsSegments(arText);
    expect(arSeg.encoding).toBe("UCS-2");
    expect(arSeg.charCount).toBe(61); // Exactly 61 characters
    expect(arSeg.segments).toBe(1); // 61 <= 70: single segment, no split cost!
  });

  it("calculates multi-segment concatenated boundaries accurately", () => {
    // GSM-7 long text (> 160 chars) splits at 153 chars/segment
    const longGsm = "A".repeat(170);
    const gsmAnalysis = calculateSmsSegments(longGsm);
    expect(gsmAnalysis.encoding).toBe("GSM-7");
    expect(gsmAnalysis.segments).toBe(2);
    expect(gsmAnalysis.remainingInSegment).toBe(153 * 2 - 170);

    // UCS-2 long Arabic text (> 70 chars) splits at 67 chars/segment
    const longArabic = "مرحبا بكم في منصة كريدي للتجارة والائتمان الرقمي بالمغرب ".repeat(2);
    const arAnalysis = calculateSmsSegments(longArabic);
    expect(arAnalysis.encoding).toBe("UCS-2");
    expect(arAnalysis.segments).toBe(2);
  });
});

describe("Phase 24: Gateway Provider Adapters & Callbacks", () => {
  it("Infobip adapter validates webhook signature and parses delivery reports", async () => {
    const secret = "infobip-secret-key-123";
    const provider = new InfobipSmsProvider({
      apiKey: "test-api-key",
      baseUrl: "https://test.api.infobip.com",
      webhookSecret: secret,
    });

    expect(provider.getCapabilities().supportsDeliveryReceipts).toBe(true);
    expect(provider.getCapabilities().supportsAlphanumericSenderId).toBe(true);

    const rawPayload = JSON.stringify({
      results: [
        {
          messageId: "ib_msg_884920",
          to: "+212661982214",
          status: { groupName: "DELIVERED", name: "DELIVERED_TO_HANDSET" },
          doneAt: new Date().toISOString(),
        },
      ],
    });

    const validSig = createHmac("sha256", secret).update(rawPayload).digest("hex");
    const headers = new Headers();
    headers.set("x-callback-signature", validSig);

    // 1. Signature verification
    const verified = await provider.verifyWebhookSignature({
      rawBody: rawPayload,
      headers,
    });
    expect(verified).toBe(true);

    // 2. Tampered signature rejected
    const forged = await provider.verifyWebhookSignature({
      rawBody: rawPayload,
      headers: new Headers({ "x-callback-signature": "bad_hex_signature" }),
    });
    expect(forged).toBe(false);

    // 3. Parse receipt
    const receipt = provider.parseDeliveryReceipt(rawPayload);
    expect(receipt).not.toBeNull();
    expect(receipt!.providerReference).toBe("ib_msg_884920");
    expect(receipt!.status).toBe("delivered");
  });

  it("Twilio adapter parses status callbacks and validates X-Twilio-Signature", async () => {
    const authToken = "twilio-secret-token";
    const provider = new TwilioSmsProvider({
      accountSid: "AC_test_account_sid",
      authToken,
      from: "KREDI",
    });

    const url = "https://kredi.ma/api/webhooks/sms";
    const bodyParams = new URLSearchParams();
    bodyParams.set("MessageSid", "SM_twilio_12345");
    bodyParams.set("MessageStatus", "delivered");
    const rawBody = bodyParams.toString();

    // Twilio signature calculation: HMAC-SHA1(authToken, url + sorted params)
    const dataToSign = `${url}MessageSidSM_twilio_12345MessageStatusdelivered`;
    const twilioSig = createHmac("sha1", authToken).update(dataToSign).digest("base64");

    const verified = await provider.verifyWebhookSignature({
      rawBody,
      headers: new Headers({ "x-twilio-signature": twilioSig }),
      url,
    });
    expect(verified).toBe(true);

    const receipt = provider.parseDeliveryReceipt(rawBody);
    expect(receipt).not.toBeNull();
    expect(receipt!.providerReference).toBe("SM_twilio_12345");
    expect(receipt!.status).toBe("delivered");
  });

  it("Webhook endpoint processes delivery receipts idempotently", async () => {
    process.env.SMS_WEBHOOK_SECRET = "test-webhook-secret";

    // 1. Seed a sent notification
    const [notif] = await db
      .insert(notifications)
      .values({
        recipientPhone: "+212661982214",
        channel: "sms",
        template: "credit",
        payload: { amount: "100.00 MAD" },
        status: "sent",
        providerReference: "ref_webhook_test_100",
      })
      .returning();

    const body = JSON.stringify({
      providerReference: "ref_webhook_test_100",
      status: "delivered",
    });
    const sig = createHmac("sha256", "test-webhook-secret").update(body).digest("hex");

    // 2. Deliver receipt via route
    const req1 = new Request("https://kredi.ma/api/webhooks/sms", {
      method: "POST",
      body,
      headers: { "x-kredi-signature": sig },
    });
    const res1 = await smsWebhookRoute(req1);
    expect(res1.status).toBe(200);

    const [updated] = await db
      .select()
      .from(notifications)
      .where(eq(notifications.id, notif!.id));
    expect(updated!.status).toBe("delivered");
    expect(updated!.deliveredAt).not.toBeNull();

    // 3. Replay same delivery receipt: idempotent, returns updated: false, stays delivered
    const req2 = new Request("https://kredi.ma/api/webhooks/sms", {
      method: "POST",
      body,
      headers: { "x-kredi-signature": sig },
    });
    const res2 = await smsWebhookRoute(req2);
    expect(res2.status).toBe(200);
    const json2 = await res2.json();
    expect(json2.data.updated).toBe(false);

    const [stillDelivered] = await db
      .select()
      .from(notifications)
      .where(eq(notifications.id, notif!.id));
    expect(stillDelivered!.status).toBe("delivered");
  });
});

describe("Phase 24: Financial Independence Invariant", () => {
  it("guarantees ledger transactions commit irrevocably even if SMS provider fails or throws", async () => {
    const { ctx } = await merchantWithShop(db);
    const customer = await customerIn(db, ctx, { phone: nextPhone() });

    // Install a failing SMS provider
    const failingProvider: SandboxSmsProvider = new SandboxSmsProvider();
    failingProvider.setSimulatedFailure("carrier_network_timeout");
    setSmsProviderForTests(failingProvider);

    // Post a real financial credit transaction
    const creditResult = await postCredit(db, ctx, customer.id, {
      amountMinor: 25_000, // 250.00 MAD
      operationId: op(),
      overrideLimit: false,
      notify: true,
      note: "Achat épicerie avec SMS en échec",
    });

    expect(creditResult.account.balanceMinor).toBe(25_000);

    // Verify database row is 100% committed
    const [txRow] = await db
      .select()
      .from(ledgerTransactions)
      .where(eq(ledgerTransactions.id, creditResult.transaction.id));
    expect(txRow).toBeDefined();
    expect(txRow!.amountMinor).toBe(25_000);
  });
});
