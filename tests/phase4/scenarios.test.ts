import { beforeEach, describe, expect, it } from "vitest";
import { desc, eq } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import { devOutbox, ledgerTransactions, users } from "@/server/db/schema";
import { SESSION_COOKIE } from "@/server/auth/service";
import { POST as requestOtpRoute } from "@/app/api/auth/request-otp/route";
import { POST as verifyOtpRoute } from "@/app/api/auth/verify-otp/route";
import { POST as shopsRoute } from "@/app/api/shops/route";
import { POST as localeRoute } from "@/app/api/locale/route";
import { POST as customersPost } from "@/app/api/customers/route";
import { GET as accountGet } from "@/app/api/accounts/[id]/route";
import { POST as creditRoute } from "@/app/api/accounts/[id]/credit/route";
import { POST as paymentRoute } from "@/app/api/accounts/[id]/payment/route";
import { GET as ledgerRoute } from "@/app/api/accounts/[id]/ledger/route";
import { POST as reversalRoute } from "@/app/api/transactions/[id]/reversal/route";
import { GET as txRoute } from "@/app/api/transactions/[id]/route";
import { GET as receiptRoute } from "@/app/api/transactions/[id]/receipt/route";
import { POST as syncRoute } from "@/app/api/sync/route";
import { GET as myAccountsRoute } from "@/app/api/me/accounts/route";
import { GET as myLedgerRoute } from "@/app/api/me/accounts/[id]/ledger/route";
import { GET as summaryRoute } from "@/app/api/shops/summary/route";
import { processNotifications } from "@/server/domain/notifications";
import { checkAccount } from "@/server/domain/reconciliation";
import { customerAccounts } from "@/server/db/schema";
import { call, freshDb, merchantWithShop, nextPhone, op, sessionCookieFor } from "../helpers";

/**
 * Phase 4 §55: the eight required workflows, end to end through the HTTP
 * route handlers (session cookie, CSRF origin check, validation, domain,
 * database, audit, events, notifications), exactly as the app calls them.
 */
let db: Db;
beforeEach(async () => {
  db = await freshDb();
});

type Data = Record<string, unknown>;
const data = <T = Data>(r: { json: Data }) => r.json.data as T;

/** Real login: request an OTP, read it from the dev SMS outbox, verify it. */
async function login(phone: string, intent?: "customer") {
  expect((await call(requestOtpRoute, { body: { phone } })).status).toBe(200);
  const [m] = await db.select().from(devOutbox).where(eq(devOutbox.recipientPhone, phone)).orderBy(desc(devOutbox.createdAt)).limit(1);
  const code = /(\d{6})/.exec(m!.body)![1]!;
  const r = await call(verifyOtpRoute, { body: { phone, code, ...(intent ? { intent } : {}) } });
  expect(r.status).toBe(200);
  const cookie = r.headers.getSetCookie().find((c) => c.startsWith(`${SESSION_COOKIE}=`))!.split(";")[0]!;
  return { cookie, next: data<{ next: string }>(r).next };
}

async function balanceOf(cookie: string, id: string) {
  return data<{ balanceMinor: number }>(await call(accountGet, { method: "GET", cookie, params: { id } })).balanceMinor;
}

async function reconciles(id: string) {
  const [row] = await db.select().from(customerAccounts).where(eq(customerAccounts.id, id));
  return (await checkAccount(db, row!)).result;
}

describe("Phase 4 required scenarios", () => {
  it("1. new merchant → login → shop → create customer → add credit → updated balance", async () => {
    const m = await login(nextPhone());
    expect(m.next).toBe("/onboarding");
    const shop = await call(shopsRoute, { cookie: m.cookie, body: { shopName: "Hanout Atlas", ownerName: "Youssef", defaultCreditLimitMinor: 100_000, notifyCustomers: true } });
    expect(shop.status).toBe(200);
    const c = await call(customersPost, { cookie: m.cookie, body: { name: "Ahmed Benali", phone: "0661000111" } });
    const id = data<{ id: string }>(c).id;
    const cr = await call(creditRoute, { cookie: m.cookie, params: { id }, body: { amountMinor: 30_000, operationId: op() } });
    expect([cr.status, cr.json.status]).toEqual([200, "posted"]);
    expect(await balanceOf(m.cookie, id)).toBe(30_000);
    const dash = data<{ outstandingMinor: number }>(await call(summaryRoute, { method: "GET", cookie: m.cookie }));
    expect(dash.outstandingMinor).toBe(30_000);
    expect(await reconciles(id)).toBe("match");
  });

  it("2. existing customer → credit → customer notified → customer dashboard shows the same authoritative balance", async () => {
    const { ctx } = await merchantWithShop(db, "Hanout Atlas");
    const cookie = await sessionCookieFor(db, ctx.userId);
    const phone = nextPhone();
    const id = data<{ id: string }>(await call(customersPost, { cookie, body: { name: "Salma", phone, language: "fr" } })).id;
    await call(creditRoute, { cookie, params: { id }, body: { amountMinor: 30_000, operationId: op() } });
    const cr = await call(creditRoute, { cookie, params: { id }, body: { amountMinor: 15_000, operationId: op() } });
    await processNotifications(db); // dev provider: writes to the dev SMS outbox
    const sms = await db.select().from(devOutbox).where(eq(devOutbox.recipientPhone, phone));
    const msg = sms.find((s) => s.body.includes(String(cr.json.reference)))!;
    expect(msg, JSON.stringify(sms.map((s) => s.body))).toBeTruthy();
    expect(msg.body).toContain("150,00");
    expect(msg.body).toContain("450,00");
    const customer = await login(phone, "customer");
    expect(customer.next).toBe("/c");
    const mine = data<{ items: { id: string; balanceMinor: number; shopName: string }[] }>(await call(myAccountsRoute, { method: "GET", cookie: customer.cookie })).items;
    expect(mine).toEqual([expect.objectContaining({ id, balanceMinor: 45_000, shopName: "Hanout Atlas" })]);
    expect(await balanceOf(cookie, id)).toBe(45_000);
  });

  it("3. repayment → balance decreases → the customer sees the payment", async () => {
    const { ctx } = await merchantWithShop(db);
    const cookie = await sessionCookieFor(db, ctx.userId);
    const phone = nextPhone();
    const id = data<{ id: string }>(await call(customersPost, { cookie, body: { name: "Omar", phone } })).id;
    await call(creditRoute, { cookie, params: { id }, body: { amountMinor: 45_000, operationId: op() } });
    const p = await call(paymentRoute, { cookie, params: { id }, body: { amountMinor: 10_000, method: "cash", operationId: op() } });
    expect(p.json.status).toBe("posted");
    expect(await balanceOf(cookie, id)).toBe(35_000);
    // Overpayment is refused, not absorbed (D-11).
    const over = await call(paymentRoute, { cookie, params: { id }, body: { amountMinor: 35_001, method: "cash", operationId: op() } });
    expect(over.json.error?.code).toBe("AMOUNT_EXCEEDS_BALANCE");
    const customer = await login(phone, "customer");
    const lines = data<{ items: { type: string; amountMinor: number; balanceAfterMinor: number }[] }>(
      await call(myLedgerRoute, { method: "GET", cookie: customer.cookie, params: { id } }),
    ).items;
    expect(lines[0]).toEqual(expect.objectContaining({ type: "payment", amountMinor: 10_000, balanceAfterMinor: 35_000 }));
    // Full payment: settled.
    await call(paymentRoute, { cookie, params: { id }, body: { amountMinor: 35_000, method: "cash", operationId: op() } });
    expect(await balanceOf(cookie, id)).toBe(0);
    const acc = data<{ label: string }>(await call(accountGet, { method: "GET", cookie, params: { id } }));
    expect(acc.label).toBe("settled");
    expect(await reconciles(id)).toBe("match");
  });

  it("4. wrong transaction → authorised reversal → balance recalculated → original still visible", async () => {
    const { ctx } = await merchantWithShop(db);
    const cookie = await sessionCookieFor(db, ctx.userId);
    const id = data<{ id: string }>(await call(customersPost, { cookie, body: { name: "Rachid", phone: nextPhone() } })).id;
    await call(creditRoute, { cookie, params: { id }, body: { amountMinor: 10_000, operationId: op() } });
    const wrong = await call(creditRoute, { cookie, params: { id }, body: { amountMinor: 7_200, operationId: op() } });
    const wrongId = data<{ transaction: { id: string } }>(wrong).transaction.id;
    const rv = await call(reversalRoute, { cookie, params: { id: wrongId }, body: { reason: "wrong_amount", replacementAmountMinor: 2_700, operationId: op() } });
    expect(rv.status).toBe(200);
    expect(await balanceOf(cookie, id)).toBe(12_700);
    const original = data<{ transaction: { status: string; amountMinor: number; reversedByReference: string } }>(
      await call(txRoute, { method: "GET", cookie, params: { id: wrongId } }),
    ).transaction;
    expect(original).toEqual(expect.objectContaining({ status: "reversed", amountMinor: 7_200 }));
    const all = data<{ items: { type: string }[] }>(await call(ledgerRoute, { method: "GET", cookie, params: { id } })).items;
    expect(all.map((x) => x.type)).toEqual(["credit", "reversal", "credit", "credit"]);
    const receipt = data<{ text: string }>(await call(receiptRoute, { method: "GET", cookie, params: { id: data<{ transaction: { id: string } }>(rv).transaction.id } })).text;
    expect(receipt).toContain(original.reversedByReference);
    expect(await reconciles(id)).toBe("match");
  });

  it("5. offline credit → queued on the phone → sync → posted once, even if the sync is sent twice", async () => {
    const { ctx } = await merchantWithShop(db);
    const cookie = await sessionCookieFor(db, ctx.userId);
    const id = data<{ id: string }>(await call(customersPost, { cookie, body: { name: "Hind", phone: nextPhone() } })).id;
    const operationId = op();
    const offlineBody = { amountMinor: 2_500, operationId, notify: true, deviceId: "device-abc123", clientRecordedAt: new Date(Date.now() - 60_000).toISOString() };
    const batch = { operations: [{ kind: "credit", accountId: id, body: offlineBody }] };
    const first = await call(syncRoute, { cookie, body: batch });
    const second = await call(syncRoute, { cookie, body: batch });
    expect(data<{ results: { status: string }[] }>(first).results[0]!.status).toBe("applied");
    expect(data<{ results: { status: string }[] }>(second).results[0]!.status).toBe("replayed");
    const rows = await db.select().from(ledgerTransactions).where(eq(ledgerTransactions.clientOperationId, operationId));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.source).toBe("offline_sync");
    expect(rows[0]!.deviceId).toBe("device-abc123");
    expect(await balanceOf(cookie, id)).toBe(2_500);
  });

  it("6. duplicate submission (double tap, retry after timeout) → one transaction", async () => {
    const { ctx } = await merchantWithShop(db);
    const cookie = await sessionCookieFor(db, ctx.userId);
    const id = data<{ id: string }>(await call(customersPost, { cookie, body: { name: "Imane", phone: nextPhone() } })).id;
    const body = { amountMinor: 4_000, operationId: op() };
    const results = await Promise.all([1, 2, 3].map(() => call(creditRoute, { cookie, params: { id }, body })));
    expect(new Set(results.map((r) => r.json.reference)).size).toBe(1);
    expect(results.filter((r) => r.json.status === "posted")).toHaveLength(1);
    expect(await balanceOf(cookie, id)).toBe(4_000);
  });

  it("7. wrong shop → access denied, nothing written", async () => {
    const a = await merchantWithShop(db, "A");
    const b = await merchantWithShop(db, "B");
    const cookieA = await sessionCookieFor(db, a.ctx.userId);
    const cookieB = await sessionCookieFor(db, b.ctx.userId);
    const id = data<{ id: string }>(await call(customersPost, { cookie: cookieA, body: { name: "Laila", phone: nextPhone() } })).id;
    for (const r of [
      await call(accountGet, { method: "GET", cookie: cookieB, params: { id } }),
      await call(ledgerRoute, { method: "GET", cookie: cookieB, params: { id } }),
      await call(creditRoute, { cookie: cookieB, params: { id }, body: { amountMinor: 100, operationId: op() } }),
      await call(paymentRoute, { cookie: cookieB, params: { id }, body: { amountMinor: 100, method: "cash", operationId: op() } }),
    ]) {
      expect([r.status, r.json.error?.code]).toEqual([404, "NOT_FOUND"]);
    }
    expect(await db.select().from(ledgerTransactions)).toHaveLength(0);
  });

  it("8. Arabic user → create customer → add credit → view transaction: Arabic messages, Arabic receipt, Arabic SMS", async () => {
    const m = await login(nextPhone());
    await call(shopsRoute, { cookie: m.cookie, body: { shopName: "حانوت النور", ownerName: "يوسف", defaultCreditLimitMinor: 50_000, notifyCustomers: true } });
    const lr = await call(localeRoute, { cookie: m.cookie, body: { locale: "ar" } });
    expect(lr.status).toBe(200);
    const phone = nextPhone();
    // The merchant records that this customer reads Arabic (the form preselects the merchant's UI language).
    const c = await call(customersPost, { cookie: m.cookie, body: { name: "فاطمة الزهراء", phone, language: "ar" } });
    const id = data<{ id: string; name: string }>(c).id;
    expect(data<{ name: string }>(c).name).toBe("فاطمة الزهراء");
    const dup = await call(customersPost, { cookie: m.cookie, body: { name: "فاطمه", phone } });
    expect(dup.json.error?.message).toBe("هاد الرقم ديجا كاين فالكناش.");
    const cr = await call(creditRoute, { cookie: m.cookie, params: { id }, body: { amountMinor: 12_000, operationId: op() } });
    const txId = data<{ transaction: { id: string } }>(cr).transaction.id;
    const receipt = data<{ text: string }>(await call(receiptRoute, { method: "GET", cookie: m.cookie, params: { id: txId } })).text;
    expect(receipt).toContain("وصل KREDI");
    expect(receipt).toContain("فاطمة الزهراء");
    expect(receipt).toContain("120,00");
    const over = await call(creditRoute, { cookie: m.cookie, params: { id }, body: { amountMinor: 50_000, operationId: op() } });
    expect(over.json.error?.code).toBe("CREDIT_LIMIT_EXCEEDED");
    expect(over.json.error?.message).toMatch(/[؀-ۿ]/);
    await processNotifications(db);
    const sms = (await db.select().from(devOutbox).where(eq(devOutbox.recipientPhone, phone))).map((s) => s.body);
    // The customer's recorded language is Arabic.
    expect(sms.some((b) => b.includes("حانوت النور") && b.includes("الباقي عليك"))).toBe(true);
    const [u] = await db.select().from(users).where(eq(users.phone, phone));
    expect(u).toBeUndefined(); // the customer has not signed up: messages still reach them
  });
});
