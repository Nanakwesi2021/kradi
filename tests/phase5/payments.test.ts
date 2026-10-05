import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import { customerAccounts, ledgerTransactions, notifications, paymentAttempts, paymentEvents, paymentWebhooks, payments, sandboxProviderPayments } from "@/server/db/schema";
import { POST as payRoute } from "@/app/api/me/payments/route";
import { GET as myPaymentRoute } from "@/app/api/me/payments/[id]/route";
import { POST as webhookRoute } from "@/app/api/webhooks/payments/[provider]/route";
import { POST as refundRoute } from "@/app/api/payments/[id]/refund/route";
import { GET as shopPaymentsRoute } from "@/app/api/payments/route";
import { setPaymentProviderForTests, type PaymentProviderAdapter } from "@/integrations/payments/provider";
import { SandboxProvider, sandboxComplete, signSandboxWebhook } from "@/integrations/payments/sandbox";
import {
  canTransitionPayment,
  expireStalePayments,
  getMyPayment,
  handlePaymentWebhook,
  initiatePayment,
  PAYMENT_TRANSITIONS,
  reconcilePayments,
  refundPayment,
  retryPayment,
} from "@/server/domain/payments";
import { dispatchDomainEvents } from "@/server/domain/notifications";
import { postCredit, recordPayment } from "@/server/domain/ledger";
import { checkAccount } from "@/server/domain/reconciliation";
import { AppError } from "@/server/errors";
import { actorFor, call, customerIn, freshDb, merchantWithShop, nextPhone, op, sessionCookieFor, staffOf, grantAdmin } from "../helpers";

let db: Db;
let sandbox: SandboxProvider;
beforeEach(async () => {
  db = await freshDb();
  sandbox = new SandboxProvider();
  setPaymentProviderForTests(sandbox);
});
afterEach(() => setPaymentProviderForTests(undefined));

const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
    return "OK";
  } catch (e) {
    return e instanceof AppError ? e.code : String(e);
  }
};

/** Shop, customer owing 600 MAD, the customer's actor and cookie. */
async function world(balanceMinor = 60_000) {
  const shop = await merchantWithShop(db, "Al Amal", null);
  const phone = nextPhone();
  const account = await customerIn(db, shop.ctx, { phone, name: "Samira" });
  await postCredit(db, shop.ctx, account.id, { amountMinor: balanceMinor, operationId: op(), overrideLimit: false, notify: false });
  const customer = await actorFor(db, phone);
  return { shop, account, customer, cookie: await sessionCookieFor(db, customer.userId) };
}

async function deliver(body: string, signature: string) {
  const req = new Request("https://kredi.test/api/webhooks/payments/sandbox", { method: "POST", body, headers: { "x-sandbox-signature": signature } });
  const res = await webhookRoute(req, { params: Promise.resolve({ provider: "sandbox" }) });
  return { status: res.status, json: (await res.json()) as { outcome: string } };
}

async function complete(paymentId: string, outcome: "succeeded" | "failed" | "cancelled", opts: { amountMinor?: number; currency?: string } = {}) {
  const [a] = await db.select().from(paymentAttempts).where(eq(paymentAttempts.paymentId, paymentId)).orderBy(paymentAttempts.attemptNo);
  const attempts = await db.select().from(paymentAttempts).where(eq(paymentAttempts.paymentId, paymentId));
  const latest = attempts.sort((x, y) => y.attemptNo - x.attemptNo)[0] ?? a!;
  const done = (await sandboxComplete(latest.providerReference!, outcome, opts))!;
  return { ...done, delivery: await deliver(done.body, done.signature) };
}

const ledgerRows = async (accountId: string) => db.select().from(ledgerTransactions).where(eq(ledgerTransactions.accountId, accountId));
const balance = async (accountId: string) => (await db.select().from(customerAccounts).where(eq(customerAccounts.id, accountId)))[0]!.balanceMinor;

describe("state machine (§63)", () => {
  it("allows only the documented transitions", () => {
    expect(canTransitionPayment("pending", "succeeded")).toBe(true);
    expect(canTransitionPayment("succeeded", "refunded")).toBe(true);
    expect(canTransitionPayment("succeeded", "failed")).toBe(false);
    expect(canTransitionPayment("refunded", "succeeded")).toBe(false);
    expect(canTransitionPayment("initiated", "succeeded")).toBe(false);
    expect(canTransitionPayment("expired", "succeeded")).toBe(true); // late provider confirmation only
    expect(PAYMENT_TRANSITIONS.refunded).toHaveLength(0);
  });
});

describe("payment lifecycle with the sandbox provider", () => {
  it("initiate → nothing posted → signed webhook → verified with provider → ledger once → notification", async () => {
    const w = await world();
    const r = await call(payRoute, { cookie: w.cookie, body: { accountId: w.account.id, amountMinor: 20_000, idempotencyKey: op() } });
    expect(r.status).toBe(200);
    const p = r.json.data as { id: string; status: string; checkoutUrl: string; testMode: boolean };
    expect([p.status, p.testMode]).toEqual(["pending", true]);
    expect(p.checkoutUrl).toMatch(/^\/dev\/pay\/SBX_/);
    // Initiating never touches the balance.
    expect(await balance(w.account.id)).toBe(60_000);
    expect(await ledgerRows(w.account.id)).toHaveLength(1);

    const done = await complete(p.id, "succeeded");
    expect(done.delivery).toEqual({ status: 200, json: { received: true, outcome: "accepted" } });
    expect(await balance(w.account.id)).toBe(40_000);
    const rows = await ledgerRows(w.account.id);
    const posted = rows.find((x) => x.clientOperationId === p.id)!;
    expect([posted.type, posted.amountMinor, posted.source, posted.paymentMethod]).toEqual(["payment", 20_000, "payment_provider", "card"]);

    // Customer status read shows the same authoritative result with the ledger reference.
    const status = await call(myPaymentRoute, { method: "GET", cookie: w.cookie, params: { id: p.id } });
    expect(status.json.data).toMatchObject({ status: "succeeded", ledgerReference: posted.reference, balanceMinor: 40_000 });

    // Exactly one customer message, the digital-payment one (no duplicate "payment recorded").
    await dispatchDomainEvents(db);
    const msgs = await db.select().from(notifications).where(eq(notifications.accountId, w.account.id));
    expect(msgs.filter((m) => m.template.startsWith("digital_payment_succeeded"))).toHaveLength(1);
    expect(msgs.filter((m) => m.template === "payment")).toHaveLength(0);
    // Every step is traceable.
    const events = await db.select().from(paymentEvents).where(eq(paymentEvents.paymentId, p.id));
    expect(events.map((e) => e.toStatus)).toEqual(["initiated", "pending", "succeeded"]);
    const [acc] = await db.select().from(customerAccounts).where(eq(customerAccounts.id, w.account.id));
    expect((await checkAccount(db, acc!)).result).toBe("match");
  });

  it("failure and cancellation post nothing; failure tells the customer", async () => {
    const w = await world();
    const p = await initiatePayment(db, w.customer, { accountId: w.account.id, amountMinor: 10_000, idempotencyKey: op() });
    await complete(p.id, "failed");
    expect((await getMyPayment(db, w.customer, p.id)).status).toBe("failed");
    expect(await balance(w.account.id)).toBe(60_000);
    await dispatchDomainEvents(db);
    const [m] = await db.select().from(notifications).where(eq(notifications.template, "digital_payment_failed"));
    expect(m).toBeTruthy();
  });

  it("retry: a new attempt on the same payment, posted once even if two attempts succeed", async () => {
    const w = await world();
    const p = await initiatePayment(db, w.customer, { accountId: w.account.id, amountMinor: 10_000, idempotencyKey: op() });
    const first = (await db.select().from(paymentAttempts).where(eq(paymentAttempts.paymentId, p.id)))[0]!;
    await complete(p.id, "failed");
    const retried = await retryPayment(db, w.customer, p.id);
    expect(retried.attempts).toBe(2);
    expect(retried.status).toBe("pending");
    await complete(p.id, "succeeded");
    expect(await balance(w.account.id)).toBe(50_000);
    // The first (failed) session is somehow captured later: never a second ledger row; flagged.
    await db.update(sandboxProviderPayments).set({ status: "pending" }).where(eq(sandboxProviderPayments.reference, first.providerReference!));
    const late = (await sandboxComplete(first.providerReference!, "succeeded"))!;
    await deliver(late.body, late.signature);
    expect((await ledgerRows(w.account.id)).filter((x) => x.source === "payment_provider")).toHaveLength(1);
    const [row] = await db.select().from(payments).where(eq(payments.id, p.id));
    expect([row!.status, row!.reviewReason]).toEqual(["succeeded", "duplicate_capture"]);
  });

  it("expiry: an abandoned session expires, nothing posted; a late provider confirmation still counts", async () => {
    const w = await world();
    const p = await initiatePayment(db, w.customer, { accountId: w.account.id, amountMinor: 5_000, idempotencyKey: op() });
    await db.update(payments).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(payments.id, p.id));
    expect((await expireStalePayments(db)).expired).toBe(1);
    expect((await getMyPayment(db, w.customer, p.id)).status).toBe("expired");
    expect(await balance(w.account.id)).toBe(60_000);
    await complete(p.id, "succeeded"); // customer finished on the provider page after expiry
    expect((await getMyPayment(db, w.customer, p.id)).status).toBe("succeeded");
    expect(await balance(w.account.id)).toBe(55_000);
  });

  it("expiry sweep asks the provider first: a paid session is never expired", async () => {
    const w = await world();
    const p = await initiatePayment(db, w.customer, { accountId: w.account.id, amountMinor: 5_000, idempotencyKey: op() });
    const [a] = await db.select().from(paymentAttempts).where(eq(paymentAttempts.paymentId, p.id));
    await sandboxComplete(a!.providerReference!, "succeeded"); // webhook lost
    await db.update(payments).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(payments.id, p.id));
    await expireStalePayments(db);
    expect((await getMyPayment(db, w.customer, p.id)).status).toBe("succeeded");
    expect(await balance(w.account.id)).toBe(55_000);
  });

  it("delayed webhook / customer closed the browser: the status read verifies with the provider", async () => {
    const w = await world();
    const p = await initiatePayment(db, w.customer, { accountId: w.account.id, amountMinor: 5_000, idempotencyKey: op() });
    const [a] = await db.select().from(paymentAttempts).where(eq(paymentAttempts.paymentId, p.id));
    await sandboxComplete(a!.providerReference!, "succeeded"); // no webhook delivered
    await db.update(payments).set({ updatedAt: new Date(Date.now() - 10_000) }).where(eq(payments.id, p.id));
    expect((await getMyPayment(db, w.customer, p.id)).status).toBe("succeeded");
    expect(await balance(w.account.id)).toBe(55_000);
  });
});

describe("idempotency (§20)", () => {
  it("same key → same payment; same key with other amount → refused; double submit → one payment", async () => {
    const w = await world();
    const key = op();
    const a = await initiatePayment(db, w.customer, { accountId: w.account.id, amountMinor: 1_000, idempotencyKey: key });
    const b = await initiatePayment(db, w.customer, { accountId: w.account.id, amountMinor: 1_000, idempotencyKey: key });
    expect(b.id).toBe(a.id);
    expect(await codeOf(initiatePayment(db, w.customer, { accountId: w.account.id, amountMinor: 2_000, idempotencyKey: key }))).toBe("IDEMPOTENCY_MISMATCH");
    const key2 = op();
    const both = await Promise.allSettled([1, 2].map(() => initiatePayment(db, w.customer, { accountId: w.account.id, amountMinor: 3_000, idempotencyKey: key2 })));
    const ids = new Set(both.filter((x) => x.status === "fulfilled").map((x) => (x as PromiseFulfilledResult<{ id: string }>).value.id));
    expect(ids.size).toBe(1);
    expect((await db.select().from(payments).where(eq(payments.idempotencyKey, key2))).length).toBe(1);
  });
});

describe("webhook security (§15–17, §47)", () => {
  it("forged signature, stale (replayed) signature and malformed bodies are rejected and change nothing", async () => {
    const w = await world();
    const p = await initiatePayment(db, w.customer, { accountId: w.account.id, amountMinor: 10_000, idempotencyKey: op() });
    const [a] = await db.select().from(paymentAttempts).where(eq(paymentAttempts.paymentId, p.id));
    const body = JSON.stringify({ eventId: "evt_forged", reference: a!.providerReference, status: "succeeded", amountMinor: 10_000, currency: "MAD" });
    expect((await deliver(body, "t=1,v1=deadbeef")).status).toBe(401);
    expect((await deliver(body, "")).status).toBe(401);
    const old = signSandboxWebhook(body, new Date(Date.now() - 10 * 60_000));
    expect((await deliver(body, old)).json.outcome).toBe("rejected");
    expect((await deliver("not json", signSandboxWebhook("not json"))).status).toBe(400);
    expect(await balance(w.account.id)).toBe(60_000);
    const hooks = await db.select().from(paymentWebhooks);
    expect(hooks.every((h) => h.outcome === "rejected")).toBe(true);
    expect(hooks.find((h) => h.rejectReason === "stale")?.signatureValid).toBe(true);
    // Unknown provider name: not configured → 404.
    const res = await webhookRoute(new Request("https://kredi.test/x", { method: "POST", body }), { params: Promise.resolve({ provider: "cmi" }) });
    expect(res.status).toBe(404);
  });

  it("a signed event is only a hint: the provider's own status decides (status tampering)", async () => {
    const w = await world();
    const p = await initiatePayment(db, w.customer, { accountId: w.account.id, amountMinor: 10_000, idempotencyKey: op() });
    const [a] = await db.select().from(paymentAttempts).where(eq(paymentAttempts.paymentId, p.id));
    // Validly signed "succeeded" event while the provider still says pending.
    const body = JSON.stringify({ eventId: "evt_lie", reference: a!.providerReference, status: "succeeded", amountMinor: 10_000, currency: "MAD" });
    expect((await deliver(body, signSandboxWebhook(body))).json.outcome).toBe("ignored");
    expect((await db.select().from(payments).where(eq(payments.id, p.id)))[0]!.status).toBe("pending");
    expect(await balance(w.account.id)).toBe(60_000);
  });

  it("duplicate and replayed webhooks are processed once", async () => {
    const w = await world();
    const p = await initiatePayment(db, w.customer, { accountId: w.account.id, amountMinor: 10_000, idempotencyKey: op() });
    const done = await complete(p.id, "succeeded");
    const again = await Promise.all([deliver(done.body, done.signature), deliver(done.body, done.signature)]);
    expect(again.map((x) => x.json.outcome)).toEqual(["duplicate", "duplicate"]);
    expect(await balance(w.account.id)).toBe(50_000);
    expect((await ledgerRows(w.account.id)).filter((x) => x.source === "payment_provider")).toHaveLength(1);
  });

  it("out-of-order events cannot move a payment backwards", async () => {
    const w = await world();
    const p = await initiatePayment(db, w.customer, { accountId: w.account.id, amountMinor: 10_000, idempotencyKey: op() });
    const [a] = await db.select().from(paymentAttempts).where(eq(paymentAttempts.paymentId, p.id));
    await complete(p.id, "succeeded");
    // A late "failed" event (different id) for the same reference.
    await db.update(sandboxProviderPayments).set({ status: "failed" }).where(eq(sandboxProviderPayments.reference, a!.providerReference!));
    const body = JSON.stringify({ eventId: "evt_late_fail", reference: a!.providerReference, status: "failed", amountMinor: 10_000, currency: "MAD" });
    expect((await deliver(body, signSandboxWebhook(body))).json.outcome).toBe("ignored");
    expect((await db.select().from(payments).where(eq(payments.id, p.id)))[0]!.status).toBe("succeeded");
    expect(await balance(w.account.id)).toBe(50_000);
  });

  it("amount mismatch (250 expected, 2 500 reported) and currency mismatch are refused and flagged", async () => {
    const w = await world();
    const p1 = await initiatePayment(db, w.customer, { accountId: w.account.id, amountMinor: 25_000, idempotencyKey: op() });
    await complete(p1.id, "succeeded", { amountMinor: 250_000 });
    const p2 = await initiatePayment(db, w.customer, { accountId: w.account.id, amountMinor: 1_000, idempotencyKey: op() });
    await complete(p2.id, "succeeded", { currency: "EUR" });
    expect(await balance(w.account.id)).toBe(60_000);
    const rows = await db.select().from(payments);
    expect(rows.find((r) => r.id === p1.id)!.reviewReason).toBe("amount_mismatch");
    expect(rows.find((r) => r.id === p2.id)!.reviewReason).toBe("currency_mismatch");
    expect(rows.every((r) => r.ledgerTransactionId === null)).toBe(true);
  });

  it("client tampering: amount above balance, status/currency fields, other account", async () => {
    const w = await world();
    const other = await customerIn(db, w.shop.ctx);
    const send = (body: unknown) => call(payRoute, { cookie: w.cookie, body });
    expect((await send({ accountId: w.account.id, amountMinor: 60_001, idempotencyKey: op() })).json.error?.code).toBe("AMOUNT_EXCEEDS_BALANCE");
    expect((await send({ accountId: w.account.id, amountMinor: 100, idempotencyKey: op(), status: "succeeded" })).json.error?.code).toBe("VALIDATION");
    expect((await send({ accountId: w.account.id, amountMinor: 100, idempotencyKey: op(), currency: "EUR" })).json.error?.code).toBe("VALIDATION");
    expect((await send({ accountId: w.account.id, amountMinor: 10.5, idempotencyKey: op() })).json.error?.code).toBe("VALIDATION");
    expect((await send({ accountId: other.id, amountMinor: 100, idempotencyKey: op() })).json.error?.code).toBe("NOT_FOUND");
    expect(await db.select().from(payments)).toHaveLength(0);
  });

  it("the balance was paid in cash meanwhile: the provider success is not forced into the ledger", async () => {
    const w = await world(10_000);
    const p = await initiatePayment(db, w.customer, { accountId: w.account.id, amountMinor: 10_000, idempotencyKey: op() });
    await recordPayment(db, w.shop.ctx, w.account.id, { amountMinor: 10_000, method: "cash", operationId: op(), notify: false });
    await complete(p.id, "succeeded");
    expect(await balance(w.account.id)).toBe(0); // never negative
    const [row] = await db.select().from(payments).where(eq(payments.id, p.id));
    expect([row!.status, row!.ledgerStatus, row!.reviewReason]).toEqual(["succeeded", "needs_review", "ledger_refused:AMOUNT_EXCEEDS_BALANCE"]);
  });
});

describe("no provider / provider errors (§73)", () => {
  it("NOT CONFIGURED → refused, nothing created; provider down → failed with no money taken", async () => {
    const w = await world();
    setPaymentProviderForTests(null);
    expect(await codeOf(initiatePayment(db, w.customer, { accountId: w.account.id, amountMinor: 1_000, idempotencyKey: op() }))).toBe("PAYMENT_UNAVAILABLE");
    expect(await db.select().from(payments)).toHaveLength(0);
    const broken: PaymentProviderAdapter = { ...sandbox, name: "sandbox", testMode: true, parseWebhook: sandbox.parseWebhook, getPayment: sandbox.getPayment, createPayment: async () => Promise.reject(new Error("timeout")) };
    setPaymentProviderForTests(broken);
    expect(await codeOf(initiatePayment(db, w.customer, { accountId: w.account.id, amountMinor: 1_000, idempotencyKey: op() }))).toBe("PAYMENT_PROVIDER_ERROR");
    const [row] = await db.select().from(payments);
    expect([row!.status, row!.failureReason]).toEqual(["failed", "provider_error"]);
    expect(await balance(w.account.id)).toBe(60_000);
  });
});

describe("refunds (§21)", () => {
  it("owner refund: provider refund, then a linked ledger correction; staff and other shops cannot", async () => {
    const w = await world();
    const p = await initiatePayment(db, w.customer, { accountId: w.account.id, amountMinor: 20_000, idempotencyKey: op() });
    await complete(p.id, "succeeded");
    expect(await balance(w.account.id)).toBe(40_000);
    const staff = await staffOf(db, w.shop.ctx);
    expect(await codeOf(refundPayment(db, staff, p.id))).toBe("FORBIDDEN");
    const otherShop = await merchantWithShop(db, "Other");
    const res = await call(refundRoute, { cookie: await sessionCookieFor(db, otherShop.ctx.userId), params: { id: p.id }, body: {} });
    expect(res.status).toBe(404);
    const r = await refundPayment(db, w.shop.ctx, p.id);
    expect(r.status).toBe("succeeded");
    expect(await balance(w.account.id)).toBe(60_000); // the debt is back
    const rev = (await ledgerRows(w.account.id)).find((x) => x.id === r.reversalTransactionId)!;
    expect([rev.type, rev.reason?.startsWith("provider_refund")]).toEqual(["reversal", true]);
    expect((await db.select().from(payments).where(eq(payments.id, p.id)))[0]!.status).toBe("refunded");
    expect(await codeOf(refundPayment(db, w.shop.ctx, p.id))).toBe("PAYMENT_INVALID_STATE");
  });
});

describe("reconciliation (§44–45)", () => {
  it("matches when KREDI, provider and ledger agree; flags provider and ledger differences without repairing", async () => {
    const w = await world();
    const admin = await actorFor(db);
    await grantAdmin(db, admin.userId);
    const adminActor = { ...admin, adminRole: "platform_owner" as const };
    const p = await initiatePayment(db, w.customer, { accountId: w.account.id, amountMinor: 20_000, idempotencyKey: op() });
    await complete(p.id, "succeeded");
    const ok = await reconcilePayments(db, adminActor);
    expect([ok.checked, ok.mismatches.length]).toEqual([1, 0]);
    // Provider now reports 200 MAD for a 250 MAD... here: 200 vs 199.
    const [a] = await db.select().from(paymentAttempts).where(eq(paymentAttempts.paymentId, p.id));
    await db.update(sandboxProviderPayments).set({ amountMinor: 19_900 }).where(eq(sandboxProviderPayments.reference, a!.providerReference!));
    // A provider-sourced ledger row with no payment behind it.
    const ctx = { ...w.shop.ctx, role: "staff" as const };
    await recordPayment(db, ctx, w.account.id, { amountMinor: 100, method: "card", operationId: op(), notify: false }, "payment_provider");
    const bad = await reconcilePayments(db, adminActor);
    expect(bad.mismatches.map((m) => m.kind).sort()).toEqual(["ledger_orphan", "provider_amount"]);
    expect(await balance(w.account.id)).toBe(39_900); // nothing "adjusted" by reconciliation
    expect(await codeOf(reconcilePayments(db, w.customer))).toBe("FORBIDDEN");
  });
});

describe("IDOR and tenant isolation (§47)", () => {
  it("another customer or another shop cannot see or act on a payment", async () => {
    const w = await world();
    const p = await initiatePayment(db, w.customer, { accountId: w.account.id, amountMinor: 1_000, idempotencyKey: op() });
    const stranger = await actorFor(db, nextPhone());
    expect(await codeOf(getMyPayment(db, stranger, p.id))).toBe("NOT_FOUND");
    expect(await codeOf(retryPayment(db, stranger, p.id))).toBe("NOT_FOUND");
    const otherShop = await merchantWithShop(db, "Other");
    const list = await call(shopPaymentsRoute, { method: "GET", cookie: await sessionCookieFor(db, otherShop.ctx.userId) });
    expect((list.json.data as { items: unknown[] }).items).toHaveLength(0);
    const mine = await call(shopPaymentsRoute, { method: "GET", cookie: await sessionCookieFor(db, w.shop.ctx.userId) });
    expect((mine.json.data as { items: { id: string }[] }).items.map((x) => x.id)).toEqual([p.id]);
    // The provider reference of another payment cannot be used to complete this one.
    const p2 = await initiatePayment(db, w.customer, { accountId: w.account.id, amountMinor: 2_000, idempotencyKey: op() });
    const [a1] = await db.select().from(paymentAttempts).where(eq(paymentAttempts.paymentId, p.id));
    await sandboxComplete(a1!.providerReference!, "succeeded");
    const forged = JSON.stringify({ eventId: "evt_x", reference: a1!.providerReference, status: "succeeded", amountMinor: 2_000, currency: "MAD" });
    const r = await handlePaymentWebhook(db, sandbox, forged, new Headers({ "x-sandbox-signature": signSandboxWebhook(forged) }));
    expect(r.outcome).toBe("ignored"); // amount of event ≠ payment p (1 000): flagged, not applied to p2
    expect((await db.select().from(payments).where(eq(payments.id, p2.id)))[0]!.status).toBe("pending");
  });
});
