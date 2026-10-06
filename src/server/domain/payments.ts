import "server-only";
import { requireAdminPermission } from "../admin/core";
import { requireFlag } from "../admin/flags";
import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, lt, or, sql } from "drizzle-orm";
import { getPaymentProvider, type PaymentProviderAdapter, type ProviderPayment, type ProviderPaymentStatus } from "@/integrations/payments/provider";
import type { Db, Executor } from "../db/client";
import {
  customerAccounts,
  ledgerTransactions,
  merchants,
  paymentAttempts,
  paymentEvents,
  paymentReconciliationFindings,
  paymentRefunds,
  paymentWebhooks,
  payments,
  shops,
} from "../db/schema";
import { AppError, isUniqueViolation } from "../errors";
import { currentContext } from "../observability/context";
import { log } from "../log";
import { inc } from "../metrics";
import { requirePermission, type Actor, type MerchantContext } from "../auth/context";
import { writeAudit } from "./audit";
import { emit } from "./events";
import { track } from "./analytics";
import { recordPayment, reverseTransaction } from "./ledger";
import { requireOwnAccount } from "./portal";

/**
 * Digital payments (Phase 5 §10–25, §44–47, §63–65).
 *
 * Separation (§65): the provider says whether money moved; this service
 * records the provider lifecycle (payments, payment_attempts, payment_events,
 * payment_webhooks, payment_refunds); the ledger records the business effect,
 * once, through recordPayment with client_operation_id = payments.id. Nothing
 * here writes a balance directly.
 *
 * Trust (§15–17): the client chooses an account and an amount; the server
 * re-reads the balance and caps the amount. A webhook is only a hint: after
 * its signature and freshness are verified, the provider is asked again
 * (getPayment) and its answer is compared with the expected amount and MAD.
 * The client's view of a payment's status is never an input.
 *
 * State machine (docs/payments.md):
 *   initiated ─▶ pending ─▶ processing ─▶ succeeded ─▶ refunded
 *       │           │            │
 *       └───────────┴────────────┴─▶ failed | cancelled | expired ─▶ pending (retry, new attempt)
 *   expired ─▶ succeeded only when the provider confirms the money was taken (late capture)
 */
export type PaymentStatus = "initiated" | "pending" | "processing" | "succeeded" | "failed" | "cancelled" | "expired" | "refunded";

export const PAYMENT_TRANSITIONS: Record<PaymentStatus, readonly PaymentStatus[]> = {
  initiated: ["pending", "failed", "cancelled", "expired"],
  pending: ["processing", "succeeded", "failed", "cancelled", "expired"],
  processing: ["succeeded", "failed", "cancelled"],
  succeeded: ["refunded"],
  failed: ["pending", "succeeded"],
  cancelled: ["pending", "succeeded"],
  expired: ["pending", "succeeded"],
  refunded: [],
};
export function canTransitionPayment(from: PaymentStatus, to: PaymentStatus): boolean {
  return PAYMENT_TRANSITIONS[from].includes(to);
}

/** Checkout session lifetime. */
export const PAYMENT_TTL_MS = 30 * 60_000;
export const MAX_PAYMENT_ATTEMPTS = 5;

type PaymentRow = typeof payments.$inferSelect;
type AttemptRow = typeof paymentAttempts.$inferSelect;
type Source = "customer" | "webhook" | "provider_check" | "expiry" | "reconciliation" | "admin" | "merchant";

const PROVIDER_TO_KREDI: Record<ProviderPaymentStatus, PaymentStatus> = {
  pending: "pending",
  processing: "processing",
  succeeded: "succeeded",
  failed: "failed",
  cancelled: "cancelled",
  refunded: "refunded",
};

// ---------------------------------------------------------------- views

export interface PaymentView {
  id: string;
  accountId: string;
  shopName: string;
  amountMinor: number;
  currency: "MAD";
  status: PaymentStatus;
  method: "digital";
  provider: string;
  testMode: boolean;
  checkoutUrl: string | null;
  expiresAt: string;
  createdAt: string;
  ledgerTransactionId: string | null;
  ledgerReference: string | null;
  balanceMinor: number;
  attempts: number;
}

async function view(db: Executor, p: PaymentRow): Promise<PaymentView> {
  const [ctx] = await db
    .select({ shopName: shops.name, balanceMinor: customerAccounts.balanceMinor })
    .from(customerAccounts)
    .innerJoin(shops, eq(shops.id, customerAccounts.shopId))
    .where(eq(customerAccounts.id, p.accountId))
    .limit(1);
  const [latest] = await db.select().from(paymentAttempts).where(eq(paymentAttempts.paymentId, p.id)).orderBy(desc(paymentAttempts.attemptNo)).limit(1);
  const [tx] = p.ledgerTransactionId
    ? await db.select({ reference: ledgerTransactions.reference }).from(ledgerTransactions).where(eq(ledgerTransactions.id, p.ledgerTransactionId)).limit(1)
    : [];
  const provider = getPaymentProvider();
  return {
    id: p.id,
    accountId: p.accountId,
    shopName: ctx?.shopName ?? "",
    amountMinor: p.amountMinor,
    currency: "MAD",
    status: p.status as PaymentStatus,
    method: "digital",
    provider: p.provider,
    testMode: provider?.name === p.provider ? provider.testMode : false,
    checkoutUrl: p.status === "pending" || p.status === "initiated" ? (latest?.checkoutUrl ?? null) : null,
    expiresAt: p.expiresAt.toISOString(),
    createdAt: p.createdAt.toISOString(),
    ledgerTransactionId: p.ledgerTransactionId,
    ledgerReference: tx?.reference ?? null,
    balanceMinor: ctx?.balanceMinor ?? 0,
    attempts: latest?.attemptNo ?? 0,
  };
}

// ---------------------------------------------------------------- state changes

/**
 * The only way a payment changes status: checked against the state machine,
 * conditional on the current status (no lost update), recorded in
 * payment_events, logged. Returns false when the transition is not allowed
 * (out-of-order webhook, double processing) — nothing changes then.
 */
async function transition(
  db: Executor,
  p: PaymentRow,
  to: PaymentStatus,
  source: Source,
  detail: Record<string, unknown> = {},
  extra: Partial<typeof payments.$inferInsert> = {},
  attemptId?: string,
): Promise<PaymentRow | null> {
  const from = p.status as PaymentStatus;
  if (!canTransitionPayment(from, to)) {
    log.info("payment.transition_ignored", { paymentId: p.id, from, to, source });
    return null;
  }
  const [row] = await db
    .update(payments)
    .set({ status: to, updatedAt: new Date(), ...extra })
    .where(and(eq(payments.id, p.id), eq(payments.status, from)))
    .returning();
  if (!row) return null;
  await db.insert(paymentEvents).values({ paymentId: p.id, attemptId: attemptId ?? null, fromStatus: from, toStatus: to, source, detail });
  log.info("payment.status_changed", { paymentId: p.id, from, to, source });
  return row;
}

async function loadPayment(db: Executor, id: string): Promise<PaymentRow> {
  const [p] = await db.select().from(payments).where(eq(payments.id, id)).limit(1);
  if (!p) throw new AppError("NOT_FOUND");
  return p;
}

/** A merchant context for posting a verified provider payment (role staff: payment.record only). */
async function systemContext(db: Executor, shopId: string, actorUserId: string): Promise<MerchantContext> {
  const [row] = await db
    .select({ shop: shops, merchantStatus: merchants.status })
    .from(shops)
    .innerJoin(merchants, eq(merchants.id, shops.merchantId))
    .where(eq(shops.id, shopId))
    .limit(1);
  if (!row) throw new AppError("NOT_FOUND");
  return {
    userId: actorUserId,
    phone: "",
    name: "KREDI",
    locale: "en",
    adminRole: null,
    sessionId: "",
    requestId: randomUUID(),
    role: "staff",
    staffName: "KREDI",
    shop: {
      id: row.shop.id,
      name: row.shop.name,
      merchantId: row.shop.merchantId,
      currency: "MAD",
      timezone: row.shop.timezone,
      defaultCreditLimitMinor: row.shop.defaultCreditLimitMinor,
      overdueAfterDays: row.shop.overdueAfterDays,
      allowOwnerOverLimit: row.shop.allowOwnerOverLimit,
      notifyCustomers: row.shop.notifyCustomers,
      maxTransactionMinor: row.shop.maxTransactionMinor,
      // A restricted merchant still collects (Phase 7 §12); anything else but active stops.
      status: row.merchantStatus === "active" ? row.shop.status : row.merchantStatus === "restricted" && row.shop.status === "active" ? "restricted" : "suspended",
    },
  };
}

// ---------------------------------------------------------------- initiate / retry

export async function initiatePayment(db: Db, actor: Actor, input: { accountId: string; amountMinor: number; idempotencyKey: string }): Promise<PaymentView> {
  const account = await requireOwnAccount(db, actor, input.accountId);
  const provider = getPaymentProvider();
  if (!provider) throw new AppError("PAYMENT_UNAVAILABLE");
  await requireFlag(db, "online_payments", account.shopId);
  // Phase 7 §13: no new online payment to a suspended, deactivated or unapproved merchant.
  const [m] = await db.select({ status: merchants.status, shopStatus: shops.status }).from(shops).innerJoin(merchants, eq(merchants.id, shops.merchantId)).where(eq(shops.id, account.shopId));
  if (!m || (m.status !== "active" && m.status !== "restricted") || m.shopStatus !== "active") throw new AppError("PAYMENT_UNAVAILABLE", { reason: "merchant_unavailable" });

  // Idempotent: the same key from the same person returns the same payment.
  const [existing] = await db.select().from(payments).where(eq(payments.idempotencyKey, input.idempotencyKey)).limit(1);
  if (existing) {
    if (existing.initiatedBy !== actor.userId || existing.accountId !== account.id || existing.amountMinor !== input.amountMinor) throw new AppError("IDEMPOTENCY_MISMATCH");
    return getMyPayment(db, actor, existing.id);
  }

  if (account.status === "closed") throw new AppError("ACCOUNT_INACTIVE");
  // The amount is checked against the balance read on the server, never a client figure.
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) throw new AppError("VALIDATION", { fields: { amountMinor: "positive_integer" } });
  if (input.amountMinor > account.balanceMinor) throw new AppError("AMOUNT_EXCEEDS_BALANCE", { balanceMinor: account.balanceMinor });

  const expiresAt = new Date(Date.now() + PAYMENT_TTL_MS);
  const { payment, attempt } = await db.transaction(async (tx) => {
    const [payment] = await tx
      .insert(payments)
      .values({
        shopId: account.shopId,
        accountId: account.id,
        provider: provider.name,
        amountMinor: input.amountMinor,
        currency: "MAD",
        status: "initiated",
        idempotencyKey: input.idempotencyKey,
        initiatedBy: actor.userId,
        expiresAt,
      })
      .returning();
    const [attempt] = await tx
      .insert(paymentAttempts)
      .values({ paymentId: payment!.id, attemptNo: 1, provider: provider.name, status: "initiated", idempotencyKey: `${payment!.id}:1`, expiresAt })
      .returning();
    await tx.insert(paymentEvents).values({ paymentId: payment!.id, attemptId: attempt!.id, fromStatus: null, toStatus: "initiated", source: "customer", detail: { amountMinor: input.amountMinor } });
    await writeAudit(tx, {
      shopId: account.shopId,
      actorUserId: actor.userId,
      action: "payment.initiated",
      entityType: "payment",
      entityId: payment!.id,
      requestId: actor.requestId,
      metadata: { accountId: account.id, amountMinor: input.amountMinor, provider: provider.name },
    });
    return { payment: payment!, attempt: attempt! };
  });
  log.info("payment.created", { paymentId: payment.id, provider: provider.name, amountMinor: payment.amountMinor });
  await openProviderSession(db, provider, payment, attempt);
  await track(db, "payment_initiated", { shop: { id: account.shopId } }, { attempts: 1 });
  return getMyPayment(db, actor, payment.id);
}

async function openProviderSession(db: Db, provider: PaymentProviderAdapter, payment: PaymentRow, attempt: AttemptRow) {
  const base = process.env.APP_URL?.replace(/\/$/, "") ?? "";
  try {
    const started = Date.now();
    const r = await provider.createPayment({
      idempotencyKey: attempt.idempotencyKey,
      amountMinor: payment.amountMinor,
      currency: "MAD",
      description: `KREDI ${payment.id.slice(0, 8)}`,
      returnUrl: `${base}/c/a/${payment.accountId}/payments/${payment.id}`,
      expiresAt: attempt.expiresAt,
    });
    log.info("payment.provider_response", { paymentId: payment.id, attempt: attempt.attemptNo, provider: provider.name, status: r.status, ms: Date.now() - started });
    await db
      .update(paymentAttempts)
      .set({ providerReference: r.reference, checkoutUrl: r.checkoutUrl, status: "pending", updatedAt: new Date() })
      .where(eq(paymentAttempts.id, attempt.id));
    const fresh = await loadPayment(db, payment.id);
    await transition(db, fresh, "pending", "customer", { attempt: attempt.attemptNo }, { providerReference: r.reference }, attempt.id);
  } catch (e) {
    log.warn("payment.provider_error", { paymentId: payment.id, attempt: attempt.attemptNo, error: e instanceof Error ? e.message : String(e) });
    await db.update(paymentAttempts).set({ status: "failed", failureReason: "provider_error", updatedAt: new Date() }).where(eq(paymentAttempts.id, attempt.id));
    const fresh = await loadPayment(db, payment.id);
    await transition(db, fresh, "failed", "customer", { reason: "provider_error" }, { failureReason: "provider_error" }, attempt.id);
    throw new AppError("PAYMENT_PROVIDER_ERROR");
  }
}

/** A new attempt on the same payment: same payments.id, so the ledger can still post only once. */
export async function retryPayment(db: Db, actor: Actor, paymentId: string): Promise<PaymentView> {
  const p = await ownPayment(db, actor, paymentId);
  if (!["failed", "cancelled", "expired"].includes(p.status)) throw new AppError("PAYMENT_INVALID_STATE");
  const provider = getPaymentProvider();
  if (!provider || provider.name !== p.provider) throw new AppError("PAYMENT_UNAVAILABLE");
  const account = await requireOwnAccount(db, actor, p.accountId);
  if (p.amountMinor > account.balanceMinor) throw new AppError("AMOUNT_EXCEEDS_BALANCE", { balanceMinor: account.balanceMinor });
  const [last] = await db.select().from(paymentAttempts).where(eq(paymentAttempts.paymentId, p.id)).orderBy(desc(paymentAttempts.attemptNo)).limit(1);
  const attemptNo = (last?.attemptNo ?? 0) + 1;
  if (attemptNo > MAX_PAYMENT_ATTEMPTS) throw new AppError("RATE_LIMITED");
  const expiresAt = new Date(Date.now() + PAYMENT_TTL_MS);
  const [attempt] = await db
    .insert(paymentAttempts)
    .values({ paymentId: p.id, attemptNo, provider: provider.name, status: "initiated", idempotencyKey: `${p.id}:${attemptNo}`, expiresAt })
    .returning();
  await db.update(payments).set({ expiresAt, failureReason: null, updatedAt: new Date() }).where(eq(payments.id, p.id));
  // pending is reached through openProviderSession (failed/cancelled/expired → pending).
  await openProviderSession(db, provider, await loadPayment(db, p.id), attempt!);
  return getMyPayment(db, actor, p.id);
}

// ---------------------------------------------------------------- verification (webhook, poll, expiry)

/**
 * Applies the provider's authoritative state to one attempt. Amount and
 * currency must match what KREDI expected; otherwise nothing is posted and
 * the payment is flagged for review (never "adjusted").
 */
async function applyProviderState(db: Db, attempt: AttemptRow, pp: ProviderPayment, source: Source): Promise<{ outcome: "applied" | "ignored" | "mismatch"; reason?: string }> {
  const p = await loadPayment(db, attempt.paymentId);
  if (pp.reference !== attempt.providerReference) return { outcome: "ignored", reason: "reference_mismatch" };
  if (pp.currency !== p.currency) {
    await flagReview(db, p, "currency_mismatch", { expected: p.currency, provider: pp.currency }, source);
    return { outcome: "mismatch", reason: "currency_mismatch" };
  }
  if (pp.amountMinor !== p.amountMinor) {
    await flagReview(db, p, "amount_mismatch", { expected: p.amountMinor, provider: pp.amountMinor }, source);
    return { outcome: "mismatch", reason: "amount_mismatch" };
  }
  const to = PROVIDER_TO_KREDI[pp.status];
  await db.update(paymentAttempts).set({ status: to, updatedAt: new Date() }).where(eq(paymentAttempts.id, attempt.id));

  if (to === "succeeded") {
    // A different attempt already succeeded: the customer paid twice. Never post twice.
    if (p.status === "succeeded" || p.status === "refunded") {
      if (p.providerReference !== pp.reference) await flagReview(db, p, "duplicate_capture", { reference: pp.reference }, source);
      return { outcome: "ignored", reason: "already_succeeded" };
    }
    const moved = await transition(db, p, "succeeded", source, { reference: pp.reference, method: pp.method }, { providerReference: pp.reference, succeededAt: new Date() }, attempt.id);
    if (!moved) return { outcome: "ignored", reason: "invalid_transition" };
    await postToLedger(db, moved, pp);
    return { outcome: "applied" };
  }
  if (to === "pending") return { outcome: "ignored", reason: "no_change" };
  if (to === "refunded") return { outcome: "ignored", reason: "refund_handled_by_refund_flow" };
  // Only the current (latest) attempt may fail/cancel the payment; an old attempt's failure is history.
  const [latest] = await db.select().from(paymentAttempts).where(eq(paymentAttempts.paymentId, p.id)).orderBy(desc(paymentAttempts.attemptNo)).limit(1);
  if (latest && latest.id !== attempt.id) return { outcome: "ignored", reason: "stale_attempt" };
  const moved = await transition(db, p, to, source, { reference: pp.reference }, { failureReason: to === "processing" ? null : to }, attempt.id);
  if (!moved) return { outcome: "ignored", reason: "invalid_transition" };
  if (to === "failed" || to === "cancelled") {
    await emit(db, {
      shopId: p.shopId,
      type: "DigitalPaymentFailed",
      aggregateType: "payment",
      aggregateId: p.id,
      payload: { accountId: p.accountId, amountMinor: p.amountMinor, status: to, notifyRequested: to === "failed" },
    });
    await track(db, "payment_failed", { shop: { id: p.shopId } }, { code: to });
  }
  return { outcome: "applied" };
}

/** Posts the verified payment to the ledger (once: client_operation_id = payments.id). */
async function postToLedger(db: Db, p: PaymentRow, pp: ProviderPayment) {
  try {
    const ctx = await systemContext(db, p.shopId, p.initiatedBy);
    const r = await recordPayment(
      db,
      ctx,
      p.accountId,
      { amountMinor: p.amountMinor, method: pp.method, operationId: p.id, notify: false },
      "payment_provider",
    );
    await db.update(payments).set({ ledgerTransactionId: r.transaction.id, ledgerStatus: "posted", updatedAt: new Date() }).where(eq(payments.id, p.id));
    await emit(db, {
      shopId: p.shopId,
      type: "DigitalPaymentSucceeded",
      aggregateType: "payment",
      aggregateId: p.id,
      payload: {
        accountId: p.accountId,
        amountMinor: p.amountMinor,
        balanceAfterMinor: r.transaction.balanceAfterMinor,
        reference: r.transaction.reference,
        ledgerTransactionId: r.transaction.id,
        postedAt: new Date().toISOString(),
        notifyRequested: ctx.shop.notifyCustomers,
      },
    });
    log.info("payment.ledger_posted", { paymentId: p.id, reference: r.transaction.reference, replayed: r.replayed });
    await track(db, "payment_succeeded", { shop: { id: p.shopId } }, { replayed: r.replayed });
  } catch (e) {
    // Money moved at the provider but the ledger refused it (e.g. the balance was paid in cash
    // meanwhile): never force it in. Flag for review; refund is the merchant's decision.
    const code = e instanceof AppError ? e.code : "INTERNAL";
    await flagReview(db, p, `ledger_refused:${code}`, {}, "webhook");
    if (!(e instanceof AppError)) log.error("payment.ledger_post_failed", { paymentId: p.id, error: e });
  }
}

async function flagReview(db: Executor, p: PaymentRow, reason: string, detail: Record<string, unknown>, source: Source) {
  await db.update(payments).set({ ledgerStatus: p.ledgerStatus === "posted" ? "posted" : "needs_review", reviewReason: reason, updatedAt: new Date() }).where(eq(payments.id, p.id));
  await db.insert(paymentEvents).values({ paymentId: p.id, fromStatus: p.status, toStatus: p.status, source, detail: { review: reason, ...detail } });
  await writeAudit(db, { shopId: p.shopId, actorUserId: null, action: "payment.needs_review", entityType: "payment", entityId: p.id, metadata: { reason, ...detail } });
  log.error("payment.needs_review", { paymentId: p.id, reason, ...detail, alert: true });
}

/**
 * Webhook pipeline (§16): signature → event validation → idempotency →
 * verification with the provider → state update → ledger → audit/notification.
 * Every request is recorded in payment_webhooks with its outcome.
 */
export async function handlePaymentWebhook(
  db: Db,
  provider: PaymentProviderAdapter,
  rawBody: string,
  headers: Headers,
  now = new Date(),
): Promise<{ status: number; outcome: "accepted" | "duplicate" | "rejected" | "ignored"; reason?: string }> {
  const started = Date.now();
  const parsed = provider.parseWebhook(rawBody, headers, now);
  if (!parsed.ok) {
    await db.insert(paymentWebhooks).values({ provider: provider.name, providerEventId: null, signatureValid: parsed.reason !== "bad_signature", outcome: "rejected", rejectReason: parsed.reason, processingMs: Date.now() - started });
    await writeAudit(db, { shopId: null, actorUserId: null, action: "payment.webhook_rejected", entityType: "payment_webhook", metadata: { provider: provider.name, reason: parsed.reason } });
    log.warn("payment.webhook_rejected", { provider: provider.name, reason: parsed.reason });
    inc("webhook_rejected");
    return { status: parsed.reason === "malformed" ? 400 : 401, outcome: "rejected", reason: parsed.reason };
  }
  const ev = parsed.event;
  log.info("payment.webhook_verified", { provider: provider.name, eventId: ev.eventId, reference: ev.reference });

  const [attempt] = await db
    .select()
    .from(paymentAttempts)
    .where(and(eq(paymentAttempts.provider, provider.name), eq(paymentAttempts.providerReference, ev.reference)))
    .limit(1);
  const payment = attempt ? await loadPayment(db, attempt.paymentId) : null;
  // Replay / duplicate protection: one row per provider event id.
  const [hook] = await db
    .insert(paymentWebhooks)
    .values({
      provider: provider.name,
      providerEventId: ev.eventId,
      signatureValid: true,
      outcome: "accepted",
      providerReference: ev.reference,
      paymentId: payment?.id ?? null,
      attemptId: attempt?.id ?? null,
      shopId: payment?.shopId ?? null,
      payload: { status: ev.status, amountMinor: ev.amountMinor, currency: ev.currency, occurredAt: ev.occurredAt },
    })
    .onConflictDoNothing({ target: [paymentWebhooks.provider, paymentWebhooks.providerEventId] })
    .returning({ id: paymentWebhooks.id });
  if (!hook) {
    log.warn("payment.webhook_duplicate", { provider: provider.name, eventId: ev.eventId });
    inc("webhook_duplicates");
    return { status: 200, outcome: "duplicate" };
  }
  const finish = async (outcome: "accepted" | "ignored", reason?: string) => {
    await db.update(paymentWebhooks).set({ outcome, rejectReason: reason ?? null, processingMs: Date.now() - started }).where(eq(paymentWebhooks.id, hook.id));
    return { status: 200, outcome, reason };
  };
  if (!attempt || !payment) return finish("ignored", "unknown_reference");

  // The event amount/currency must already match; then ask the provider for the truth.
  if (ev.currency !== payment.currency || ev.amountMinor !== payment.amountMinor) {
    await flagReview(db, payment, ev.currency !== payment.currency ? "currency_mismatch" : "amount_mismatch", { expected: payment.amountMinor, event: ev.amountMinor, eventCurrency: ev.currency }, "webhook");
    return finish("ignored", ev.currency !== payment.currency ? "currency_mismatch" : "amount_mismatch");
  }
  const truth = await provider.getPayment(ev.reference);
  if (!truth) return finish("ignored", "provider_unknown_reference");
  if (truth.status !== ev.status) log.warn("payment.webhook_status_differs", { eventId: ev.eventId, event: ev.status, provider: truth.status });
  const r = await applyProviderState(db, attempt, truth, "webhook");
  return finish(r.outcome === "applied" ? "accepted" : "ignored", r.reason);
}

/** Pull verification: recovers from missed or delayed webhooks (status page, expiry sweep, reconciliation). */
export async function refreshFromProvider(db: Db, paymentId: string, source: Source = "provider_check") {
  const p = await loadPayment(db, paymentId);
  const provider = getPaymentProvider();
  if (!provider || provider.name !== p.provider) return p;
  const [attempt] = await db.select().from(paymentAttempts).where(eq(paymentAttempts.paymentId, p.id)).orderBy(desc(paymentAttempts.attemptNo)).limit(1);
  if (!attempt?.providerReference) return p;
  try {
    const truth = await provider.getPayment(attempt.providerReference);
    if (truth) await applyProviderState(db, attempt, truth, source);
  } catch (e) {
    log.warn("payment.provider_check_failed", { paymentId, error: e instanceof Error ? e.message : String(e) });
  }
  return loadPayment(db, paymentId);
}

/** Expiry sweep (§19). Checks the provider first: a payment the provider completed is never expired. */
export async function expireStalePayments(db: Db, now = new Date()) {
  const stale = await db
    .select()
    .from(payments)
    .where(and(inArray(payments.status, ["initiated", "pending"]), lt(payments.expiresAt, now)))
    .limit(100);
  let expired = 0;
  for (const p of stale) {
    const fresh = await refreshFromProvider(db, p.id, "expiry");
    if (fresh.status !== "initiated" && fresh.status !== "pending") continue;
    const moved = await transition(db, fresh, "expired", "expiry", {}, { failureReason: "expired" });
    if (moved) {
      expired++;
      await db
        .update(paymentAttempts)
        .set({ status: "expired", updatedAt: new Date() })
        .where(and(eq(paymentAttempts.paymentId, p.id), inArray(paymentAttempts.status, ["initiated", "pending"])));
    }
  }
  return { expired };
}

// ---------------------------------------------------------------- reads

async function ownPayment(db: Executor, actor: Actor, paymentId: string): Promise<PaymentRow> {
  const [p] = await db.select().from(payments).where(eq(payments.id, paymentId)).limit(1);
  if (!p) throw new AppError("NOT_FOUND");
  // Same answer for someone else's payment as for a missing one (no IDOR oracle).
  await requireOwnAccount(db, actor, p.accountId).catch(() => {
    throw new AppError("NOT_FOUND");
  });
  return p;
}

/** Customer status read. Expired sessions are expired, pending ones verified with the provider. */
export async function getMyPayment(db: Db, actor: Actor, paymentId: string): Promise<PaymentView> {
  let p = await ownPayment(db, actor, paymentId);
  if ((p.status === "pending" || p.status === "processing") && Date.now() - p.updatedAt.getTime() > 2_000) p = await refreshFromProvider(db, p.id);
  if ((p.status === "initiated" || p.status === "pending") && p.expiresAt.getTime() < Date.now()) {
    await expireStalePayments(db);
    p = await loadPayment(db, p.id);
  }
  return view(db, p);
}

export async function listMyPayments(db: Db, actor: Actor, accountId: string) {
  const a = await requireOwnAccount(db, actor, accountId);
  const rows = await db.select().from(payments).where(eq(payments.accountId, a.id)).orderBy(desc(payments.createdAt)).limit(20);
  return Promise.all(rows.map((p) => view(db, p)));
}

/** Merchant list (§43): every online payment of the shop with its true state. */
export async function listShopPayments(db: Executor, ctx: MerchantContext, limit = 50) {
  await requirePermission(db, ctx, "customer.read");
  return db
    .select({
      id: payments.id,
      accountId: payments.accountId,
      accountName: customerAccounts.displayName,
      amountMinor: payments.amountMinor,
      status: payments.status,
      ledgerStatus: payments.ledgerStatus,
      reviewReason: payments.reviewReason,
      provider: payments.provider,
      providerReference: payments.providerReference,
      ledgerTransactionId: payments.ledgerTransactionId,
      createdAt: payments.createdAt,
      refundedMinor: payments.refundedMinor,
    })
    .from(payments)
    .innerJoin(customerAccounts, eq(customerAccounts.id, payments.accountId))
    .where(eq(payments.shopId, ctx.shop.id))
    .orderBy(desc(payments.createdAt))
    .limit(limit);
}

// ---------------------------------------------------------------- refunds (§21, Phase 17 §7)

/**
 * Provider refund (money back through the provider), owner only.
 *
 * Lifecycle (finance/state.ts REFUND_TRANSITIONS):
 *   requested → approved → processing → completed | failed      (cancelled before processing)
 * - At most one live refund per payment (partial unique index): a concurrent
 *   or repeated request returns the live refund instead of creating another.
 * - The provider call carries `refund:<refund id>` as idempotency key, so a
 *   retry after a timeout or a crash never refunds twice.
 * - Failed refunds are KEPT (Phase 16 deleted them to allow a retry, which
 *   erased financial history); a new request creates a new row.
 * - "completed" happens only on the provider's confirmation (synchronous
 *   answer, getRefund, or a later idempotent re-call by the finance job). Then
 *   the ledger payment is corrected with its own linked reversal (operation id
 *   = refund id, so a replay cannot reverse twice).
 */
type RefundRow = typeof paymentRefunds.$inferSelect;

export async function refundPayment(db: Db, ctx: MerchantContext, paymentId: string) {
  await requirePermission(db, ctx, "payment.refund");
  const [p] = await db.select().from(payments).where(and(eq(payments.id, paymentId), eq(payments.shopId, ctx.shop.id))).limit(1);
  if (!p) throw new AppError("NOT_FOUND");
  const provider = getPaymentProvider();
  const [live] = await db.select().from(paymentRefunds).where(and(eq(paymentRefunds.paymentId, p.id), sql`${paymentRefunds.status} not in ('failed','cancelled')`)).limit(1);
  if (live) {
    // Idempotent: the same refund, not a second one. Completed → the payment is already refunded.
    if (live.status === "completed") throw new AppError("PAYMENT_INVALID_STATE");
    return { status: "pending" as const, refundId: live.id, reversalTransactionId: null as string | null };
  }
  if (p.status !== "succeeded") throw new AppError("PAYMENT_INVALID_STATE");
  if (!provider || provider.name !== p.provider || !provider.refund || !p.providerReference) throw new AppError("PAYMENT_UNAVAILABLE");
  let refund: RefundRow | undefined;
  try {
    [refund] = await db
      .insert(paymentRefunds)
      .values({ paymentId: p.id, amountMinor: p.amountMinor, requestedBy: ctx.userId, status: "approved", approvedBy: ctx.userId, correlationId: currentContext()?.requestId ?? null })
      .returning();
  } catch (e) {
    if (isUniqueViolation(e, "payment_refunds_one_live_per_payment")) return { status: "pending" as const, refundId: "", reversalTransactionId: null as string | null };
    throw e;
  }
  await db.update(paymentRefunds).set({ idempotencyKey: `refund:${refund!.id}` }).where(eq(paymentRefunds.id, refund!.id));
  await writeAudit(db, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "payment.refund_requested", entityType: "payment", entityId: p.id, requestId: ctx.requestId, metadata: { refundId: refund!.id, amountMinor: p.amountMinor } });
  const out = await driveRefund(db, refund!.id, ctx);
  if (out.status === "failed") throw new AppError("PAYMENT_PROVIDER_ERROR");
  return out;
}

/**
 * Moves one refund forward: approved → processing → provider (same key) →
 * completed | failed | still processing. Safe to call again at any time
 * (finance job, after a crash or a pending answer).
 */
export async function driveRefund(db: Db, refundId: string, ctx?: MerchantContext): Promise<{ status: "succeeded" | "pending" | "failed"; refundId: string; reversalTransactionId?: string | null }> {
  const [r0] = await db.select().from(paymentRefunds).where(eq(paymentRefunds.id, refundId)).limit(1);
  if (!r0) throw new AppError("NOT_FOUND");
  if (r0.status === "completed") return { status: "succeeded", refundId, reversalTransactionId: r0.reversalTransactionId };
  if (r0.status === "failed" || r0.status === "cancelled") return { status: "failed", refundId };
  if (r0.status === "requested") return { status: "pending", refundId };
  // approved → processing, or processing → processing (re-check): attempts + 1, conditional on the status read.
  const [r] = await db
    .update(paymentRefunds)
    .set({ status: "processing", attempts: sql`${paymentRefunds.attempts} + 1`, updatedAt: new Date() })
    .where(and(eq(paymentRefunds.id, refundId), eq(paymentRefunds.status, r0.status)))
    .returning();
  if (!r) return { status: "pending", refundId };
  const p = await loadPayment(db, r.paymentId);
  const provider = getPaymentProvider();
  if (!provider || provider.name !== p.provider || !provider.refund || !p.providerReference) return { status: "pending", refundId };
  let res: { refundReference: string | null; status: "succeeded" | "pending" | "failed" };
  try {
    res = await provider.refund(p.providerReference, r.amountMinor, r.idempotencyKey ?? `refund:${r.id}`);
  } catch (e) {
    // Timeout / outage: unknown outcome. Stays processing; the job re-asks with the same key.
    log.warn("payment.refund_provider_error", { refundId, error: e instanceof Error ? e.message : String(e) });
    return { status: "pending", refundId };
  }
  if (res.status === "pending") {
    if (res.refundReference) await db.update(paymentRefunds).set({ providerReference: res.refundReference, updatedAt: new Date() }).where(eq(paymentRefunds.id, refundId));
    return { status: "pending", refundId };
  }
  if (res.status === "failed") {
    await db.update(paymentRefunds).set({ status: "failed", failureReason: "provider_refused", updatedAt: new Date() }).where(and(eq(paymentRefunds.id, refundId), eq(paymentRefunds.status, "processing")));
    await writeAudit(db, { shopId: p.shopId, actorUserId: ctx?.userId ?? null, action: "payment.refund_failed", entityType: "payment", entityId: p.id, metadata: { refundId } });
    inc("finance_refunds_failed");
    return { status: "failed", refundId };
  }
  return completeRefund(db, r, p, res.refundReference, ctx);
}

async function completeRefund(db: Db, r: RefundRow, p: PaymentRow, refundReference: string | null, ctx?: MerchantContext) {
  let reversalId: string | null = r.reversalTransactionId;
  if (!reversalId && p.ledgerTransactionId) {
    try {
      const sys = ctx ?? { ...(await systemContext(db, p.shopId, r.requestedBy)), role: "owner" as const };
      const rev = await reverseTransaction(db, sys, p.ledgerTransactionId, { reason: "provider_refund", comment: `refund ${r.id}`, operationId: r.id });
      reversalId = rev.transaction.id;
    } catch (e) {
      // The provider refunded; the ledger could not record it. Never force: review, with an exception for finance.
      const code = e instanceof AppError ? e.code : "INTERNAL";
      await flagReview(db, p, `refund_ledger_refused:${code}`, { refundId: r.id }, "merchant");
    }
  }
  await db
    .update(paymentRefunds)
    .set({ status: "completed", providerReference: refundReference ?? r.providerReference, reversalTransactionId: reversalId, completedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(paymentRefunds.id, r.id), eq(paymentRefunds.status, "processing")));
  const fresh = await loadPayment(db, p.id);
  if (fresh.status === "succeeded") await transition(db, fresh, "refunded", ctx ? "merchant" : "provider_check", { refundId: r.id }, { refundedMinor: p.amountMinor });
  await writeAudit(db, { shopId: p.shopId, actorUserId: ctx?.userId ?? null, action: "payment.refund_completed", entityType: "payment", entityId: p.id, requestId: ctx?.requestId ?? null, metadata: { refundId: r.id, reversalTransactionId: reversalId, providerReference: refundReference } });
  await writeAudit(db, { shopId: p.shopId, actorUserId: ctx?.userId ?? null, action: "payment.refunded", entityType: "payment", entityId: p.id, requestId: ctx?.requestId ?? null, metadata: { refundId: r.id, reversalTransactionId: reversalId } });
  await emit(db, { shopId: p.shopId, type: "PaymentRefunded", aggregateType: "payment", aggregateId: p.id, payload: { refundId: r.id, amountMinor: p.amountMinor, reversalTransactionId: reversalId } });
  inc("finance_refunds_completed");
  return { status: "succeeded" as const, refundId: r.id, reversalTransactionId: reversalId };
}

/** Finance job: refunds left approved or processing (crash, timeout, pending provider) are driven again with the same key. */
export async function processOpenRefunds(db: Db, opts: { olderThanMs?: number } = {}) {
  const rows = await db
    .select({ id: paymentRefunds.id })
    .from(paymentRefunds)
    .where(and(inArray(paymentRefunds.status, ["approved", "processing"]), lt(paymentRefunds.updatedAt, new Date(Date.now() - (opts.olderThanMs ?? 120_000)))))
    .limit(100);
  const out = { checked: rows.length, completed: 0, failed: 0, pending: 0 };
  for (const r of rows) {
    const res = await driveRefund(db, r.id);
    if (res.status === "succeeded") out.completed++;
    else if (res.status === "failed") out.failed++;
    else out.pending++;
  }
  return out;
}

/**
 * Finance job: a payment the provider confirmed but whose ledger posting did
 * not happen (process died between the two steps) is posted now. Safe: the
 * posting is keyed by the payment id (one effect, ever), and a refusal goes to
 * review, never forced.
 */
export async function recoverUnpostedPayments(db: Db, opts: { olderThanMs?: number } = {}) {
  const rows = await db
    .select()
    .from(payments)
    .where(and(eq(payments.status, "succeeded"), eq(payments.ledgerStatus, "not_posted"), lt(payments.updatedAt, new Date(Date.now() - (opts.olderThanMs ?? 120_000)))))
    .limit(100);
  let recovered = 0;
  for (const p of rows) {
    const provider = getPaymentProvider();
    if (!provider || provider.name !== p.provider || !p.providerReference) continue;
    const truth = await provider.getPayment(p.providerReference).catch(() => null);
    if (!truth || truth.status !== "succeeded" || truth.amountMinor !== p.amountMinor || truth.currency !== p.currency) continue;
    await postToLedger(db, p, truth);
    const [after] = await db.select({ ledgerStatus: payments.ledgerStatus }).from(payments).where(eq(payments.id, p.id));
    if (after?.ledgerStatus === "posted") {
      recovered++;
      inc("finance_payment_postings_recovered");
      await writeAudit(db, { shopId: p.shopId, actorUserId: null, action: "finance.payment_posting_recovered", entityType: "payment", entityId: p.id, metadata: { providerReference: p.providerReference } });
    }
  }
  return { checked: rows.length, recovered };
}

// ---------------------------------------------------------------- reconciliation (§44–45)

/**
 * KREDI payments ↔ provider ↔ ledger. Records findings, never repairs.
 * - provider_status / provider_amount / provider_currency: the provider disagrees with KREDI;
 * - ledger_missing: succeeded but no ledger row (and not already under review);
 * - ledger_amount: ledger row amount differs from the payment;
 * - ledger_orphan: a payment_provider ledger row without a succeeded payment.
 */
export async function reconcilePayments(db: Db, actor: Actor, opts: { shopId?: string; limit?: number } = {}) {
  requireAdminPermission(actor, "payment.reconcile");
  const runId = randomUUID();
  const provider = getPaymentProvider();
  const rows = await db
    .select()
    .from(payments)
    .where(and(opts.shopId ? eq(payments.shopId, opts.shopId) : undefined, sql`${payments.status} <> 'initiated'`))
    .orderBy(desc(payments.createdAt))
    .limit(opts.limit ?? 500);
  const findings: (typeof paymentReconciliationFindings.$inferInsert)[] = [];
  const finding = (f: Omit<typeof paymentReconciliationFindings.$inferInsert, "runId">) => findings.push({ ...f, runId });
  for (const p of rows) {
    const kredi = { status: p.status, amountMinor: p.amountMinor, currency: p.currency, ledgerStatus: p.ledgerStatus };
    if (provider && provider.name === p.provider && p.providerReference) {
      const pp = await provider.getPayment(p.providerReference).catch(() => undefined);
      if (pp === undefined) finding({ paymentId: p.id, result: "mismatch", kind: "provider_unreachable", kredi });
      else if (!pp) finding({ paymentId: p.id, result: "mismatch", kind: "provider_status", kredi, provider: { found: false } });
      else {
        const expected = PROVIDER_TO_KREDI[pp.status];
        const provView = { status: pp.status, amountMinor: pp.amountMinor, currency: pp.currency };
        if (pp.amountMinor !== p.amountMinor) finding({ paymentId: p.id, result: "mismatch", kind: "provider_amount", kredi, provider: provView });
        else if (pp.currency !== p.currency) finding({ paymentId: p.id, result: "mismatch", kind: "provider_currency", kredi, provider: provView });
        else if (expected !== p.status && !(p.status === "expired" && expected === "pending")) finding({ paymentId: p.id, result: "mismatch", kind: "provider_status", kredi, provider: provView });
        else finding({ paymentId: p.id, result: "match", kind: "provider_status", kredi, provider: provView });
      }
    }
    if (p.status === "succeeded" || p.status === "refunded") {
      if (!p.ledgerTransactionId) {
        if (p.ledgerStatus !== "needs_review") finding({ paymentId: p.id, result: "mismatch", kind: "ledger_missing", kredi });
      } else {
        const [tx] = await db.select().from(ledgerTransactions).where(eq(ledgerTransactions.id, p.ledgerTransactionId)).limit(1);
        if (!tx || tx.amountMinor !== p.amountMinor || tx.type !== "payment" || tx.accountId !== p.accountId) {
          finding({ paymentId: p.id, ledgerTransactionId: p.ledgerTransactionId, result: "mismatch", kind: "ledger_amount", kredi, provider: { ledgerAmountMinor: tx?.amountMinor ?? null } });
        }
      }
    }
  }
  // Ledger rows posted by the provider path with no succeeded payment behind them.
  const orphans = await db
    .select({ id: ledgerTransactions.id, op: ledgerTransactions.clientOperationId, amountMinor: ledgerTransactions.amountMinor })
    .from(ledgerTransactions)
    .leftJoin(payments, eq(sql`${payments.id}::text`, ledgerTransactions.clientOperationId))
    .where(
      and(
        eq(ledgerTransactions.source, "payment_provider"),
        opts.shopId ? eq(ledgerTransactions.shopId, opts.shopId) : undefined,
        or(sql`${payments.id} is null`, sql`${payments.status} not in ('succeeded','refunded')`),
      ),
    );
  for (const o of orphans) finding({ ledgerTransactionId: o.id, result: "mismatch", kind: "ledger_orphan", kredi: { operationId: o.op, amountMinor: o.amountMinor } });
  if (findings.length) await db.insert(paymentReconciliationFindings).values(findings);
  const mismatches = findings.filter((f) => f.result === "mismatch");
  await writeAudit(db, { shopId: opts.shopId ?? null, actorUserId: actor.userId, action: "payment.reconciliation_run", entityType: "payment_reconciliation", entityId: runId, metadata: { checked: rows.length, mismatches: mismatches.length } });
  if (mismatches.length) log.error("payment.reconciliation_mismatch", { runId, mismatches: mismatches.length, alert: true });
  return { runId, checked: rows.length, mismatches: mismatches.map((m) => ({ paymentId: m.paymentId, ledgerTransactionId: m.ledgerTransactionId, kind: m.kind, kredi: m.kredi, provider: m.provider })) };
}
