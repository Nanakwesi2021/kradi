import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { desc, eq } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import { auditLogs, devOutbox, notifications, paymentEvents, paymentWebhooks } from "@/server/db/schema";
import { POST as requestOtpRoute } from "@/app/api/auth/request-otp/route";
import { POST as verifyOtpRoute } from "@/app/api/auth/verify-otp/route";
import { POST as payRoute } from "@/app/api/me/payments/route";
import { GET as myPaymentRoute } from "@/app/api/me/payments/[id]/route";
import { POST as sandboxRoute } from "@/app/api/dev/sandbox-pay/[reference]/route";
import { POST as smsWebhook } from "@/app/api/webhooks/sms/route";
import { GET as receiptRoute } from "@/app/api/transactions/[id]/receipt/route";
import { SESSION_COOKIE } from "@/server/auth/service";
import { setPaymentProviderForTests } from "@/integrations/payments/provider";
import { SandboxProvider } from "@/integrations/payments/sandbox";
import { postCredit } from "@/server/domain/ledger";
import { processNotifications } from "@/server/domain/notifications";
import { call, customerIn, freshDb, merchantWithShop, nextPhone, op, sessionCookieFor } from "../helpers";

let db: Db;
beforeEach(async () => {
  db = await freshDb();
  setPaymentProviderForTests(new SandboxProvider());
  process.env.SMS_WEBHOOK_SECRET = "sms-webhook-secret";
});
afterEach(() => {
  setPaymentProviderForTests(undefined);
  delete process.env.SMS_WEBHOOK_SECRET;
});

describe("Phase 5 §61: complete digital payment lifecycle, every stage observable", () => {
  it("customer → pay credit → provider → signed webhook → verified → ledger → receipt → notification → delivered", async () => {
    // Merchant works in French; the customer reads Arabic.
    const shop = await merchantWithShop(db, "Al Amal Shop", null);
    const phone = nextPhone();
    const account = await customerIn(db, shop.ctx, { phone, language: "ar" });
    await postCredit(db, shop.ctx, account.id, { amountMinor: 60_000, operationId: op(), overrideLimit: false, notify: false });

    // 1. Customer logs in (OTP from the dev SMS outbox).
    await call(requestOtpRoute, { body: { phone } });
    const [otp] = await db.select().from(devOutbox).where(eq(devOutbox.recipientPhone, phone)).orderBy(desc(devOutbox.createdAt)).limit(1);
    const code = /(\d{6})/.exec(otp!.body)![1]!;
    const login = await call(verifyOtpRoute, { body: { phone, code, intent: "customer" } });
    const cookie = login.headers.getSetCookie().find((c) => c.startsWith(`${SESSION_COOKIE}=`))!.split(";")[0]!;

    // 2. Pay 200 of 600 MAD: initiated → pending, balance unchanged.
    const init = await call(payRoute, { cookie, body: { accountId: account.id, amountMinor: 20_000, idempotencyKey: op() } });
    const payment = init.json.data as { id: string; status: string; checkoutUrl: string; balanceMinor: number };
    expect([payment.status, payment.balanceMinor]).toEqual(["pending", 60_000]);

    // 3. Provider checkout (sandbox) → signed webhook → verification → state update → ledger.
    const reference = payment.checkoutUrl.split("/").pop()!;
    const done = await call(sandboxRoute as Parameters<typeof call>[0], { params: { reference }, body: { outcome: "succeeded" } });
    expect((done.json.data as { outcome: string }).outcome).toBe("accepted");
    const [hook] = await db.select().from(paymentWebhooks);
    expect([hook!.signatureValid, hook!.outcome, hook!.paymentId]).toEqual([true, "accepted", payment.id]);

    // 4. Status page shows the ledger result.
    const status = (await call(myPaymentRoute, { method: "GET", cookie, params: { id: payment.id } })).json.data as {
      status: string;
      balanceMinor: number;
      ledgerReference: string;
      ledgerTransactionId: string;
    };
    expect([status.status, status.balanceMinor]).toEqual(["succeeded", 40_000]);

    // 5. Receipt from the ledger with the same reference.
    const receipt = await call(receiptRoute, { method: "GET", cookie: await sessionCookieFor(db, shop.ctx.userId), params: { id: status.ledgerTransactionId } });
    expect((receipt.json.data as { reference: string }).reference).toBe(status.ledgerReference);

    // 6. Notification queued → sent (in the customer's Arabic) → delivered on the provider receipt.
    await processNotifications(db);
    const [n] = await db.select().from(notifications).where(eq(notifications.template, "digital_payment_succeeded"));
    expect([n!.status, n!.locale]).toEqual(["sent", "ar"]);
    const [sms] = await db.select().from(devOutbox).where(eq(devOutbox.recipientPhone, phone)).orderBy(desc(devOutbox.createdAt)).limit(1);
    expect(sms!.body).toContain("أونلاين");
    expect(sms!.body).toContain(status.ledgerReference);
    const body = JSON.stringify({ providerReference: n!.providerReference, status: "delivered" });
    const sig = createHmac("sha256", "sms-webhook-secret").update(body).digest("hex");
    const res = await smsWebhook(new Request("https://kredi.test/api/webhooks/sms", { method: "POST", body, headers: { "x-kredi-signature": sig } }));
    expect(res.status).toBe(200);
    expect((await db.select().from(notifications).where(eq(notifications.id, n!.id)))[0]!.status).toBe("delivered");

    // Every stage left a trace.
    const states = (await db.select().from(paymentEvents).where(eq(paymentEvents.paymentId, payment.id))).map((e) => e.toStatus);
    expect(states).toEqual(["initiated", "pending", "succeeded"]);
    const actions = (await db.select().from(auditLogs)).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(["payment.initiated", "payment.recorded", "notification.delivery_receipt"]));
  });
});
