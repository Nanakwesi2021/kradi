import "server-only";
import { and, asc, desc, eq, gt, gte, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { CashSaleInput, CreditInput, PaymentInput, ReversalInput } from "@/lib/validation";
import { minor } from "@/lib/money";
import type { ErrorCode } from "@/lib/errors";
import type { Db, Executor, Tx } from "../db/client";
import { cashSales, customerAccounts, customers, ledgerTransactions, shops, staffMembers, users } from "../db/schema";
import { AppError, isUniqueViolation } from "../errors";
import { newReference } from "../secret";
import { requireActiveShop, requirePermission, type MerchantContext } from "../auth/context";
import { can } from "../auth/permissions";
import { writeAudit } from "./audit";
import { emit } from "./events";
import { track } from "./analytics";

/**
 * THE LEDGER IS THE SOURCE OF TRUTH.
 *
 * Every balance change is one INSERT into ledger_transactions plus the
 * matching update of the cached account balance, inside one DB transaction,
 * with the account row locked (SELECT … FOR UPDATE). The database verifies
 * the running-balance chain and the cached balance (migrations 0001, 0003).
 * Nothing here ever UPDATEs or DELETEs a ledger row.
 */

type TxType = "credit" | "payment" | "reversal" | "adjustment";
type Source = "merchant_app" | "offline_sync" | "payment_provider";
/** Stored status is always "posted"; "reversed" is derived from a reversal row. */
export type EffectiveStatus = "posted" | "reversed";

export interface PostedTransaction {
  id: string;
  type: TxType;
  status: EffectiveStatus;
  amountMinor: number;
  effectMinor: number;
  balanceAfterMinor: number;
  currency: "MAD";
  reference: string;
  note: string | null;
  paymentMethod: string | null;
  occurredAt: string;
  postedAt: string;
}

export interface LedgerResult {
  transaction: PostedTransaction;
  /** For corrections with a corrected amount: the replacement transaction. */
  replacement?: PostedTransaction;
  account: { id: string; name: string; balanceMinor: number; creditLimitMinor: number | null };
  previousBalanceMinor: number;
  notificationQueued: boolean;
  /** true when this request repeated an operation that was already posted */
  replayed: boolean;
}

const REF_PREFIX: Record<TxType, string> = { credit: "K", payment: "P", reversal: "C", adjustment: "A" };
/** Business rejections worth an audit trail (TRANSACTION_REJECTED). */
const AUDITED_REJECTIONS: ReadonlySet<ErrorCode> = new Set([
  "CREDIT_LIMIT_EXCEEDED",
  "AMOUNT_EXCEEDS_BALANCE",
  "AMOUNT_TOO_LARGE",
  "ACCOUNT_INACTIVE",
  "IDEMPOTENCY_MISMATCH",
  "ALREADY_REVERSED",
  "CANNOT_REVERSE",
]);

/** Offline timestamps are kept only when plausible (not in the future, at most 7 days old). */
const MAX_OFFLINE_AGE_MS = 7 * 86_400_000;
const CLOCK_SKEW_MS = 5 * 60_000;
function plausibleClientTime(iso: string | undefined, now: Date): Date | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (Number.isNaN(t) || t > now.getTime() + CLOCK_SKEW_MS || t < now.getTime() - MAX_OFFLINE_AGE_MS) return null;
  return new Date(Math.min(t, now.getTime()));
}

function toPosted(r: typeof ledgerTransactions.$inferSelect, reversed = false): PostedTransaction {
  return {
    id: r.id,
    type: r.type,
    status: reversed ? "reversed" : "posted",
    amountMinor: r.amountMinor,
    effectMinor: r.effectMinor,
    balanceAfterMinor: r.balanceAfterMinor,
    currency: "MAD",
    reference: r.reference,
    note: r.note,
    paymentMethod: r.paymentMethod,
    occurredAt: r.occurredAt.toISOString(),
    postedAt: r.postedAt.toISOString(),
  };
}

/** Amount checks shared by every money mutation: VALIDATION for malformed, AMOUNT_TOO_LARGE above the shop cap. */
function assertAmount(amountMinor: number, maxMinor: number): void {
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) throw new AppError("VALIDATION", { fields: { amountMinor: "positive_integer" } });
  if (amountMinor > maxMinor) throw new AppError("AMOUNT_TOO_LARGE", { maxMinor });
}

/** Locks the account row for the rest of the DB transaction (serialises balance changes). */
async function lockAccount(tx: Tx, shopId: string, accountId: string) {
  const rows = await tx
    .select({ account: customerAccounts, phone: customers.phone })
    .from(customerAccounts)
    .innerJoin(customers, eq(customers.id, customerAccounts.customerId))
    .where(and(eq(customerAccounts.id, accountId), eq(customerAccounts.shopId, shopId)))
    .for("update", { of: customerAccounts });
  const row = rows[0];
  // Same answer whether the account does not exist or belongs to another shop (no IDOR oracle).
  if (!row) throw new AppError("NOT_FOUND");
  return row;
}

/** Next position in the account's chain. Safe because the account row is locked. */
async function nextSeq(tx: Tx, accountId: string): Promise<number> {
  const [row] = await tx
    .select({ seq: sql<string | null>`max(${ledgerTransactions.accountSeq})` })
    .from(ledgerTransactions)
    .where(eq(ledgerTransactions.accountId, accountId));
  return Number(row?.seq ?? 0) + 1;
}

async function auditRejection(db: Db, ctx: MerchantContext, op: { kind: string; accountId?: string; amountMinor?: number; operationId: string }, code: ErrorCode) {
  if (!AUDITED_REJECTIONS.has(code)) return;
  await writeAudit(db, {
    shopId: ctx.shop.id,
    actorUserId: ctx.userId,
    action: "transaction.rejected",
    entityType: op.accountId ? "customer_account" : "shop",
    entityId: op.accountId ?? ctx.shop.id,
    requestId: ctx.requestId,
    metadata: { kind: op.kind, amountMinor: op.amountMinor ?? null, operationId: op.operationId, code },
  });
}

async function isReversed(db: Executor, id: string): Promise<boolean> {
  const [r] = await db
    .select({ id: ledgerTransactions.id })
    .from(ledgerTransactions)
    .where(eq(ledgerTransactions.reversesTransactionId, id))
    .limit(1);
  return Boolean(r);
}

/**
 * Idempotency. An operation id that was already posted returns the original
 * result; the same id with different content is refused.
 */
async function findReplay(
  db: Db,
  ctx: MerchantContext,
  operationId: string,
  expect: { accountId: string; type: TxType; amountMinor: number },
): Promise<LedgerResult | null> {
  const [prev] = await db
    .select()
    .from(ledgerTransactions)
    .where(and(eq(ledgerTransactions.shopId, ctx.shop.id), eq(ledgerTransactions.clientOperationId, operationId)))
    .limit(1);
  if (!prev) return null;
  if (prev.accountId !== expect.accountId || prev.type !== expect.type || prev.amountMinor !== expect.amountMinor) {
    throw new AppError("IDEMPOTENCY_MISMATCH");
  }
  const [acc] = await db.select().from(customerAccounts).where(eq(customerAccounts.id, prev.accountId)).limit(1);
  const reversed = await isReversed(db, prev.id);
  await writeAudit(db, {
    shopId: ctx.shop.id,
    actorUserId: ctx.userId,
    action: "transaction.replayed",
    entityType: "ledger_transaction",
    entityId: prev.id,
    requestId: ctx.requestId,
    metadata: { operationId, reference: prev.reference },
  });
  return {
    transaction: toPosted(prev, reversed),
    account: { id: acc!.id, name: acc!.displayName, balanceMinor: acc!.balanceMinor, creditLimitMinor: acc!.creditLimitMinor },
    previousBalanceMinor: minor.sub(prev.balanceAfterMinor, prev.effectMinor),
    notificationQueued: false,
    replayed: true,
  };
}

interface PostArgs {
  type: "credit" | "payment";
  accountId: string;
  amountMinor: number;
  note?: string;
  paymentMethod?: PaymentMethod;
  operationId: string;
  overrideLimit?: boolean;
  overrideReason?: string;
  notify: boolean;
  source: Source;
  clientRecordedAt?: string;
  deviceId?: string;
}

async function post(db: Db, ctx: MerchantContext, a: PostArgs): Promise<LedgerResult> {
  // A restricted merchant may still collect: debt can go down, never up (Phase 7 §12).
  requireActiveShop(ctx, { allowRestricted: a.type === "payment" });
  await requirePermission(db, ctx, a.type === "credit" ? "credit.create" : "payment.record");
  const op = { kind: a.type, accountId: a.accountId, amountMinor: a.amountMinor, operationId: a.operationId };
  try {
    assertAmount(a.amountMinor, ctx.shop.maxTransactionMinor);
    if (a.overrideLimit) {
      // An override is an explicit, permitted, justified, audited act. Never implicit.
      if (!can(ctx.role, "credit.overLimit")) {
        await requirePermission(db, ctx, "credit.overLimit");
      }
      if (!ctx.shop.allowOwnerOverLimit) throw new AppError("FORBIDDEN", { reason: "over_limit_disabled" });
      if (!a.overrideReason || a.overrideReason.trim().length < 3) {
        throw new AppError("VALIDATION", { fields: { overrideReason: "required" } });
      }
    }
    const replay = await findReplay(db, ctx, a.operationId, a);
    if (replay) return replay;
    const result = await db.transaction((tx) => postLocked(tx, ctx, a));
    await track(db, a.type === "credit" ? "credit_posted" : "payment_posted", ctx, { source: a.source, over_limit: Boolean(a.overrideLimit) });
    return result;
  } catch (e) {
    // Two concurrent requests with the same operation id: the loser reads the winner's result.
    if (isUniqueViolation(e, "ledger_shop_client_op_uq")) {
      const again = await findReplay(db, ctx, a.operationId, a);
      if (again) return again;
    }
    if (e instanceof AppError) await auditRejection(db, ctx, op, e.code);
    throw e;
  }
}

async function postLocked(tx: Tx, ctx: MerchantContext, a: PostArgs): Promise<LedgerResult> {
  const { account } = await lockAccount(tx, ctx.shop.id, a.accountId);
  // A restricted (suspended) account takes no new credit but can always be paid
  // off; a closed account takes nothing.
  if (account.status === "closed" || (a.type === "credit" && account.status !== "active")) throw new AppError("ACCOUNT_INACTIVE");

  const before = account.balanceMinor;
  const effect = a.type === "credit" ? a.amountMinor : minor.neg(a.amountMinor);
  const after = minor.add(before, effect);
  const limit = account.creditLimitMinor;

  let overLimit = false;
  if (a.type === "credit" && limit !== null && minor.compare(after, limit) > 0) {
    if (!a.overrideLimit) {
      throw new AppError("CREDIT_LIMIT_EXCEEDED", {
        balanceMinor: before,
        creditLimitMinor: limit,
        amountMinor: a.amountMinor,
        availableMinor: Math.max(0, minor.sub(limit, before)),
        canOverride: ctx.shop.allowOwnerOverLimit && can(ctx.role, "credit.overLimit"),
      });
    }
    overLimit = true;
  }
  if (a.type === "payment" && minor.compare(after, 0) < 0) {
    // Business rule D-11: no prepaid credit. Overpayment is refused, never absorbed.
    throw new AppError("AMOUNT_EXCEEDS_BALANCE", { balanceMinor: before });
  }

  const now = new Date();
  const clientTime = plausibleClientTime(a.clientRecordedAt, now);
  const seq = await nextSeq(tx, account.id);
  const [row] = await tx
    .insert(ledgerTransactions)
    .values({
      shopId: ctx.shop.id,
      accountId: account.id,
      accountSeq: seq,
      type: a.type,
      amountMinor: a.amountMinor,
      effectMinor: effect,
      balanceAfterMinor: after,
      reference: newReference(REF_PREFIX[a.type]),
      note: a.note || null,
      paymentMethod: a.paymentMethod ?? null,
      reason: overLimit ? `over_limit: ${a.overrideReason!.trim()}` : null,
      source: a.source,
      clientOperationId: a.operationId,
      clientRecordedAt: clientTime,
      deviceId: a.deviceId ?? null,
      sessionId: ctx.sessionId || null,
      metadata: overLimit ? { overLimit: { creditLimitMinor: limit, balanceBeforeMinor: before, requestedMinor: a.amountMinor } } : {},
      occurredAt: clientTime ?? now,
      createdBy: ctx.userId,
    })
    .returning();

  await tx
    .update(customerAccounts)
    .set({ balanceMinor: after, lastActivityAt: now, updatedAt: now, ...(a.type === "payment" ? { lastPaymentAt: now } : {}) })
    .where(eq(customerAccounts.id, account.id));

  const base = { shopId: ctx.shop.id, actorUserId: ctx.userId, requestId: ctx.requestId };
  await writeAudit(tx, {
    ...base,
    action: a.type === "credit" ? "credit.posted" : "payment.recorded",
    entityType: "ledger_transaction",
    entityId: row!.id,
    metadata: {
      reference: row!.reference,
      accountId: account.id,
      amountMinor: a.amountMinor,
      currency: "MAD",
      before,
      after,
      source: a.source,
      operationId: a.operationId,
      merchantId: ctx.shop.merchantId,
    },
  });
  if (overLimit) {
    await writeAudit(tx, {
      ...base,
      action: "credit.over_limit_override",
      entityType: "ledger_transaction",
      entityId: row!.id,
      metadata: {
        reference: row!.reference,
        accountId: account.id,
        previousLimitMinor: limit,
        balanceBeforeMinor: before,
        requestedMinor: a.amountMinor,
        balanceAfterMinor: after,
        reason: a.overrideReason!.trim(),
      },
    });
  }

  const evBase = { shopId: ctx.shop.id };
  const notify = a.notify && ctx.shop.notifyCustomers;
  const payload = { reference: row!.reference, accountId: account.id, amountMinor: a.amountMinor, currency: "MAD", balanceBeforeMinor: before, balanceAfterMinor: after };
  // The customer message is produced from this event by the notification
  // dispatcher, after commit, in its own transaction (notifications.ts).
  await emit(tx, {
    ...evBase,
    type: a.type === "credit" ? "CreditPosted" : "PaymentPosted",
    aggregateType: "ledger_transaction",
    aggregateId: row!.id,
    payload: {
      ...payload,
      creditLimitMinor: limit,
      postedAt: row!.postedAt.toISOString(),
      notifyRequested: notify,
      locale: ctx.locale,
    },
  });
  await emit(tx, { ...evBase, type: "BalanceUpdated", aggregateType: "customer_account", aggregateId: account.id, payload });
  if (a.type === "credit" && limit !== null) {
    if (overLimit) {
      await emit(tx, { ...evBase, type: "CreditLimitExceeded", aggregateType: "customer_account", aggregateId: account.id, payload: { ...payload, creditLimitMinor: limit } });
    } else if (after === limit) {
      await emit(tx, { ...evBase, type: "CreditLimitReached", aggregateType: "customer_account", aggregateId: account.id, payload: { ...payload, creditLimitMinor: limit } });
    }
  }


  return {
    transaction: toPosted(row!),
    account: { id: account.id, name: account.displayName, balanceMinor: after, creditLimitMinor: limit },
    previousBalanceMinor: before,
    notificationQueued: notify,
    replayed: false,
  };
}

export function postCredit(db: Db, ctx: MerchantContext, accountId: string, input: CreditInput, source: Source = "merchant_app") {
  return post(db, ctx, {
    type: "credit",
    accountId,
    amountMinor: input.amountMinor,
    note: input.note,
    operationId: input.operationId,
    overrideLimit: input.overrideLimit,
    overrideReason: input.overrideReason,
    notify: input.notify,
    source,
    clientRecordedAt: input.clientRecordedAt,
    deviceId: input.deviceId,
  });
}

/**
 * Internal reasons, never accepted from the API: "provider_refund" (payment service, after a
 * verified provider refund) and "sale_return" (commerce returns service, Phase 20: the credit
 * part of a returned sale is reversed, with a replacement for what remains owed).
 */
export type ReversalArgs = Omit<ReversalInput, "reason"> & { reason: ReversalInput["reason"] | "provider_refund" | "sale_return" };

/** Merchant input is cash only (validation); verified provider payments carry their real method. */
export type PaymentMethod = "cash" | "card" | "mobile_wallet" | "bank_transfer" | "other";

export function recordPayment(
  db: Db,
  ctx: MerchantContext,
  accountId: string,
  input: Omit<PaymentInput, "method"> & { method: PaymentMethod },
  source: Source = "merchant_app",
) {
  return post(db, ctx, {
    type: "payment",
    accountId,
    amountMinor: input.amountMinor,
    paymentMethod: input.method,
    operationId: input.operationId,
    notify: input.notify,
    source,
    clientRecordedAt: input.clientRecordedAt,
    deviceId: input.deviceId,
  });
}

/**
 * Correction (master spec §11.1): the original stays untouched; a reversal
 * row with the exact opposite effect is appended, plus an optional
 * replacement of the same type. Owner/manager only. A transaction can be
 * reversed once (unique reverses_transaction_id); reversals cannot be
 * reversed (database trigger + service check).
 */
export async function reverseTransaction(
  db: Db,
  ctx: MerchantContext,
  transactionId: string,
  input: ReversalArgs,
  /** "admin_correction": a two-person approved platform correction (Phase 7 §22). */
  source: "merchant_app" | "offline_sync" | "admin_correction" = "merchant_app",
): Promise<LedgerResult> {
  requireActiveShop(ctx);
  await requirePermission(db, ctx, "tx.reverse");
  const op = { kind: "reversal", operationId: input.operationId };
  try {
    const [already] = await db
      .select({ id: ledgerTransactions.id, reverses: ledgerTransactions.reversesTransactionId })
      .from(ledgerTransactions)
      .where(and(eq(ledgerTransactions.shopId, ctx.shop.id), eq(ledgerTransactions.clientOperationId, input.operationId)))
      .limit(1);
    if (already) {
      if (already.reverses !== transactionId) throw new AppError("IDEMPOTENCY_MISMATCH");
      const r = await getReceipt(db, ctx, already.id);
      await writeAudit(db, {
        shopId: ctx.shop.id,
        actorUserId: ctx.userId,
        action: "transaction.replayed",
        entityType: "ledger_transaction",
        entityId: already.id,
        requestId: ctx.requestId,
        metadata: { operationId: input.operationId },
      });
      return {
        transaction: r.transaction,
        replacement: r.replacement ?? undefined,
        account: r.account,
        previousBalanceMinor: r.previousBalanceMinor,
        notificationQueued: false,
        replayed: true,
      };
    }
    if (input.replacementAmountMinor !== undefined && input.reason !== "wrong_amount" && input.reason !== "sale_return") {
      throw new AppError("VALIDATION", { fields: { replacementAmountMinor: "only_for_wrong_amount" } });
    }
    if (input.reason === "other" && !input.comment) {
      throw new AppError("VALIDATION", { fields: { comment: "required" } });
    }
    if (input.replacementAmountMinor !== undefined) assertAmount(input.replacementAmountMinor, ctx.shop.maxTransactionMinor);
    const result = await db.transaction((tx) => reverseLocked(tx, ctx, transactionId, input, source));
    await track(db, "transaction_reversed", ctx, { reason: input.reason, replacement: input.replacementAmountMinor !== undefined });
    return result;
  } catch (e) {
    if (isUniqueViolation(e, "reverses_transaction_id")) {
      await auditRejection(db, ctx, op, "ALREADY_REVERSED");
      throw new AppError("ALREADY_REVERSED");
    }
    if (e instanceof AppError) await auditRejection(db, ctx, op, e.code);
    throw e;
  }
}

async function reverseLocked(
  tx: Tx,
  ctx: MerchantContext,
  transactionId: string,
  input: ReversalArgs,
  source: "merchant_app" | "offline_sync" | "admin_correction",
): Promise<LedgerResult> {
  const [orig] = await tx
    .select()
    .from(ledgerTransactions)
    .where(and(eq(ledgerTransactions.id, transactionId), eq(ledgerTransactions.shopId, ctx.shop.id)))
    .limit(1);
  if (!orig) throw new AppError("NOT_FOUND");
  if (orig.type !== "credit" && orig.type !== "payment") throw new AppError("CANNOT_REVERSE");

  const { account } = await lockAccount(tx, ctx.shop.id, orig.accountId);
  if (await isReversed(tx, orig.id)) throw new AppError("ALREADY_REVERSED");

  const now = new Date();
  const before = account.balanceMinor;
  let balance = minor.sub(before, orig.effectMinor);
  // D-11: balances never go below zero. Reversing a credit that has since been
  // paid would mean the shop owes the customer; correct the payment first.
  if (minor.compare(balance, 0) < 0 && input.replacementAmountMinor === undefined) {
    throw new AppError("AMOUNT_EXCEEDS_BALANCE", { balanceMinor: before, reason: "would_go_negative" });
  }
  const reason = input.comment ? `${input.reason}: ${input.comment}` : input.reason;
  let seq = await nextSeq(tx, account.id);
  const [reversal] = await tx
    .insert(ledgerTransactions)
    .values({
      shopId: ctx.shop.id,
      accountId: account.id,
      accountSeq: seq,
      type: "reversal",
      amountMinor: orig.amountMinor,
      effectMinor: minor.neg(orig.effectMinor),
      balanceAfterMinor: balance,
      reference: newReference("C"),
      reversesTransactionId: orig.id,
      reason,
      source,
      clientOperationId: input.operationId,
      sessionId: ctx.sessionId || null,
      metadata: { reverses: { reference: orig.reference, type: orig.type, amountMinor: orig.amountMinor } },
      occurredAt: now,
      createdBy: ctx.userId,
    })
    .returning();

  let replacement: typeof reversal | undefined;
  if (input.replacementAmountMinor !== undefined) {
    const effect = orig.type === "credit" ? input.replacementAmountMinor : minor.neg(input.replacementAmountMinor);
    balance = minor.add(balance, effect);
    if (minor.compare(balance, 0) < 0) throw new AppError("AMOUNT_EXCEEDS_BALANCE", { balanceMinor: minor.sub(balance, effect) });
    seq += 1;
    [replacement] = await tx
      .insert(ledgerTransactions)
      .values({
        shopId: ctx.shop.id,
        accountId: account.id,
        accountSeq: seq,
        type: orig.type,
        amountMinor: input.replacementAmountMinor,
        effectMinor: effect,
        balanceAfterMinor: balance,
        reference: newReference(REF_PREFIX[orig.type]),
        note: orig.note,
        paymentMethod: orig.paymentMethod,
        reason: `replaces ${orig.reference}`,
        source,
        clientOperationId: `${input.operationId}:replacement`,
        sessionId: ctx.sessionId || null,
        metadata: { replaces: { reference: orig.reference, transactionId: orig.id } },
        occurredAt: now,
        createdBy: ctx.userId,
      })
      .returning();
  }

  await tx.update(customerAccounts).set({ balanceMinor: balance, lastActivityAt: now, updatedAt: now }).where(eq(customerAccounts.id, account.id));

  await writeAudit(tx, {
    shopId: ctx.shop.id,
    actorUserId: ctx.userId,
    action: "transaction.reversed",
    entityType: "ledger_transaction",
    entityId: orig.id,
    requestId: ctx.requestId,
    metadata: {
      originalReference: orig.reference,
      reversalReference: reversal!.reference,
      replacementReference: replacement?.reference ?? null,
      accountId: account.id,
      reason,
      before,
      after: balance,
    },
  });
  const payload = {
    originalReference: orig.reference,
    reversalReference: reversal!.reference,
    replacementReference: replacement?.reference ?? null,
    accountId: account.id,
    balanceBeforeMinor: before,
    balanceAfterMinor: balance,
    reason: input.reason,
  };
  await emit(tx, {
    shopId: ctx.shop.id,
    type: "TransactionReversed",
    aggregateType: "ledger_transaction",
    aggregateId: orig.id,
    payload: {
      ...payload,
      reversalTransactionId: reversal!.id,
      originalOccurredAt: orig.occurredAt.toISOString(),
      postedAt: reversal!.postedAt.toISOString(),
      notifyRequested: ctx.shop.notifyCustomers,
      locale: ctx.locale,
    },
  });
  await emit(tx, { shopId: ctx.shop.id, type: "BalanceUpdated", aggregateType: "customer_account", aggregateId: account.id, payload });
  return {
    transaction: toPosted(reversal!),
    replacement: replacement ? toPosted(replacement) : undefined,
    account: { id: account.id, name: account.displayName, balanceMinor: balance, creditLimitMinor: account.creditLimitMinor },
    previousBalanceMinor: before,
    notificationQueued: ctx.shop.notifyCustomers,
    replayed: false,
  };
}

export async function recordCashSale(db: Db, ctx: MerchantContext, input: CashSaleInput) {
  requireActiveShop(ctx);
  await requirePermission(db, ctx, "sale.create");
  assertAmount(input.amountMinor, ctx.shop.maxTransactionMinor);
  const find = () =>
    db
      .select()
      .from(cashSales)
      .where(and(eq(cashSales.shopId, ctx.shop.id), eq(cashSales.clientOperationId, input.operationId)))
      .limit(1);
  const [prev] = await find();
  if (prev) {
    if (prev.amountMinor !== input.amountMinor) throw new AppError("IDEMPOTENCY_MISMATCH");
    return { id: prev.id, amountMinor: prev.amountMinor, replayed: true };
  }
  try {
    return await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(cashSales)
        .values({ shopId: ctx.shop.id, amountMinor: input.amountMinor, note: input.note || null, clientOperationId: input.operationId, createdBy: ctx.userId })
        .returning();
      await writeAudit(tx, {
        shopId: ctx.shop.id,
        actorUserId: ctx.userId,
        action: "cash_sale.recorded",
        entityType: "cash_sale",
        entityId: row!.id,
        requestId: ctx.requestId,
        metadata: { amountMinor: input.amountMinor, operationId: input.operationId },
      });
      return { id: row!.id, amountMinor: row!.amountMinor, replayed: false };
    });
  } catch (e) {
    if (isUniqueViolation(e, "cash_sales_shop_client_op_uq")) {
      const [again] = await find();
      if (again) return { id: again.id, amountMinor: again.amountMinor, replayed: true };
    }
    throw e;
  }
}

export async function getCashSale(db: Executor, ctx: MerchantContext, id: string) {
  const [row] = await db
    .select()
    .from(cashSales)
    .where(and(eq(cashSales.id, id), eq(cashSales.shopId, ctx.shop.id)))
    .limit(1);
  if (!row) throw new AppError("NOT_FOUND");
  return { id: row.id, amountMinor: row.amountMinor, note: row.note, occurredAt: row.occurredAt.toISOString() };
}

// ---------------------------------------------------------------- reads

export interface LedgerRow {
  id: string;
  seq: number;
  type: TxType;
  status: EffectiveStatus;
  amountMinor: number;
  effectMinor: number;
  balanceAfterMinor: number;
  currency: "MAD";
  reference: string;
  note: string | null;
  paymentMethod: string | null;
  reason: string | null;
  source: Source | "customer_app" | "payment_provider" | "admin_correction";
  occurredAt: string;
  postedAt: string;
  clientRecordedAt: string | null;
  actorName: string | null;
  reversedById: string | null;
  reversedByReference: string | null;
  reversesId: string | null;
  reversesReference: string | null;
  reversesType: TxType | null;
  reversesOccurredAt: string | null;
  accountId: string;
  accountName: string;
}

const reverser = alias(ledgerTransactions, "reverser");
const original = alias(ledgerTransactions, "original");

const ledgerSelectFields = {
  tx: ledgerTransactions,
  accountName: customerAccounts.displayName,
  actorName: sql<string | null>`coalesce(${staffMembers.displayName}, ${users.name})`,
  reversedById: reverser.id,
  reversedByReference: reverser.reference,
  reversesReference: original.reference,
  reversesType: original.type,
  reversesOccurredAt: original.occurredAt,
};

function ledgerSelect(db: Executor) {
  return db
    .select(ledgerSelectFields)
    .from(ledgerTransactions)
    .innerJoin(customerAccounts, eq(customerAccounts.id, ledgerTransactions.accountId))
    .leftJoin(users, eq(users.id, ledgerTransactions.createdBy))
    .leftJoin(staffMembers, and(eq(staffMembers.userId, ledgerTransactions.createdBy), eq(staffMembers.shopId, ledgerTransactions.shopId)))
    .leftJoin(reverser, eq(reverser.reversesTransactionId, ledgerTransactions.id))
    .leftJoin(original, eq(original.id, ledgerTransactions.reversesTransactionId));
}

type SelectRow = Awaited<ReturnType<ReturnType<typeof ledgerSelect>["execute"]>>[number];
function mapRow(r: SelectRow): LedgerRow {
  return {
    id: r.tx.id,
    seq: r.tx.accountSeq,
    type: r.tx.type,
    status: r.reversedById ? "reversed" : "posted",
    amountMinor: r.tx.amountMinor,
    effectMinor: r.tx.effectMinor,
    balanceAfterMinor: r.tx.balanceAfterMinor,
    currency: "MAD",
    reference: r.tx.reference,
    note: r.tx.note,
    paymentMethod: r.tx.paymentMethod,
    reason: r.tx.reason,
    source: r.tx.source,
    occurredAt: r.tx.occurredAt.toISOString(),
    postedAt: r.tx.postedAt.toISOString(),
    clientRecordedAt: r.tx.clientRecordedAt?.toISOString() ?? null,
    actorName: r.actorName,
    reversedById: r.reversedById,
    reversedByReference: r.reversedByReference,
    reversesId: r.tx.reversesTransactionId,
    reversesReference: r.reversesReference,
    reversesType: r.reversesType,
    reversesOccurredAt: r.reversesOccurredAt?.toISOString() ?? null,
    accountId: r.tx.accountId,
    accountName: r.accountName,
  };
}

export type LedgerFilter = "all" | "credits" | "payments" | "reversals";
const FILTER_TYPES: Record<LedgerFilter, TxType[] | null> = { all: null, credits: ["credit"], payments: ["payment"], reversals: ["reversal"] };
export const PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 50;

/**
 * One account's ledger, newest first, cursor = account_seq (stable, gap-free,
 * independent of clock ties). `next` is null on the last page.
 */
export async function listAccountLedger(
  db: Executor,
  scope: { shopId: string; accountId: string },
  opts: { filter?: LedgerFilter; beforeSeq?: number; limit?: number } = {},
) {
  const limit = Math.min(opts.limit ?? PAGE_SIZE, MAX_PAGE_SIZE);
  const types = FILTER_TYPES[opts.filter ?? "all"];
  const conds = [eq(ledgerTransactions.shopId, scope.shopId), eq(ledgerTransactions.accountId, scope.accountId)];
  if (types) conds.push(inArray(ledgerTransactions.type, types));
  if (opts.beforeSeq !== undefined) conds.push(lt(ledgerTransactions.accountSeq, opts.beforeSeq));
  const rows = await ledgerSelect(db).where(and(...conds)).orderBy(desc(ledgerTransactions.accountSeq)).limit(limit + 1);
  const items = rows.slice(0, limit).map(mapRow);
  return { items, next: rows.length > limit ? { beforeSeq: items[items.length - 1]!.seq } : null };
}

export interface ShopLedgerQuery {
  filter?: LedgerFilter;
  /** "reversed" = corrected lines only; "posted" = lines still standing. */
  status?: "posted" | "reversed";
  accountId?: string;
  /** Calendar days (YYYY-MM-DD) in the shop timezone, inclusive. */
  from?: string;
  to?: string;
  /** Opaque cursor from the previous page. */
  before?: { at: string; id: string };
  limit?: number;
}

/** Postgres timestamp text with microseconds, e.g. "2026-10-04 21:13:37.123456+00". */
export const CURSOR_AT = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}(:?\d{2})?)$/;

/**
 * Shop-wide activity, newest first, keyset on (created_at, id). The cursor
 * keeps created_at at full microsecond precision (as text from Postgres):
 * a millisecond JS Date would skip rows written in the same millisecond.
 * All filters run in SQL on indexed columns; nothing is filtered in the browser.
 */
export async function listShopLedger(db: Executor, shopId: string, opts: ShopLedgerQuery & { timezone?: string } = {}) {
  const limit = Math.min(opts.limit ?? PAGE_SIZE, MAX_PAGE_SIZE);
  const types = FILTER_TYPES[opts.filter ?? "all"];
  const tz = opts.timezone ?? "Africa/Casablanca";
  const conds = [eq(ledgerTransactions.shopId, shopId)];
  if (types) conds.push(inArray(ledgerTransactions.type, types));
  if (opts.accountId) conds.push(eq(ledgerTransactions.accountId, opts.accountId));
  if (opts.status === "reversed") conds.push(isNotNull(reverser.id));
  if (opts.status === "posted") conds.push(isNull(reverser.id));
  if (opts.from) conds.push(gte(ledgerTransactions.createdAt, sql`(${opts.from}::date)::timestamp at time zone ${tz}`));
  if (opts.to) conds.push(lt(ledgerTransactions.createdAt, sql`((${opts.to}::date) + 1)::timestamp at time zone ${tz}`));
  if (opts.before && CURSOR_AT.test(opts.before.at)) {
    const at = sql`${opts.before.at}::timestamptz`;
    conds.push(or(lt(ledgerTransactions.createdAt, at), and(eq(ledgerTransactions.createdAt, at), lt(ledgerTransactions.id, opts.before.id)))!);
  }
  const rows = await db
    .select({ ...ledgerSelectFields, cursorAt: sql<string>`${ledgerTransactions.createdAt}::text` })
    .from(ledgerTransactions)
    .innerJoin(customerAccounts, eq(customerAccounts.id, ledgerTransactions.accountId))
    .leftJoin(users, eq(users.id, ledgerTransactions.createdBy))
    .leftJoin(staffMembers, and(eq(staffMembers.userId, ledgerTransactions.createdBy), eq(staffMembers.shopId, ledgerTransactions.shopId)))
    .leftJoin(reverser, eq(reverser.reversesTransactionId, ledgerTransactions.id))
    .leftJoin(original, eq(original.id, ledgerTransactions.reversesTransactionId))
    .where(and(...conds))
    .orderBy(desc(ledgerTransactions.createdAt), desc(ledgerTransactions.id))
    .limit(limit + 1);
  const items = rows.slice(0, limit).map(mapRow);
  const last = rows.length > limit ? rows[limit - 1] : undefined;
  return { items, next: last ? { at: last.cursorAt, id: last.tx.id } : null };
}

export async function getTransaction(db: Executor, shopId: string, transactionId: string): Promise<LedgerRow> {
  const [row] = await ledgerSelect(db)
    .where(and(eq(ledgerTransactions.id, transactionId), eq(ledgerTransactions.shopId, shopId)))
    .limit(1);
  if (!row) throw new AppError("NOT_FOUND");
  return mapRow(row);
}

const REFERENCE = /^[KPCA]-[2-9A-HJ-NP-Z]{8}$/;
export const looksLikeReference = (q: string) => REFERENCE.test(q.trim().toUpperCase());

/** Merchant-scoped lookup by human reference (support, search). */
export async function findByReference(db: Executor, ctx: MerchantContext, reference: string): Promise<LedgerRow> {
  const ref = reference.trim().toUpperCase();
  if (!REFERENCE.test(ref)) throw new AppError("NOT_FOUND");
  const [row] = await ledgerSelect(db)
    .where(and(eq(ledgerTransactions.reference, ref), eq(ledgerTransactions.shopId, ctx.shop.id)))
    .limit(1);
  if (!row) throw new AppError("NOT_FOUND");
  return mapRow(row);
}

/**
 * Receipt data, rebuilt from the ledger (never from client input).
 * For a correction it carries the original line and the replacement.
 */
export async function getReceipt(db: Executor, ctx: { shop: { id: string } }, transactionId: string) {
  const t = await getTransaction(db, ctx.shop.id, transactionId);
  const [acc] = await db.select().from(customerAccounts).where(eq(customerAccounts.id, t.accountId)).limit(1);
  const [shop] = await db.select({ name: shops.name }).from(shops).where(eq(shops.id, ctx.shop.id)).limit(1);
  let replacement: LedgerRow | null = null;
  let original: LedgerRow | null = null;
  if (t.type === "reversal" && t.reversesId) {
    original = await getTransaction(db, ctx.shop.id, t.reversesId);
    const [rep] = await db
      .select({ id: ledgerTransactions.id })
      .from(ledgerTransactions)
      .where(
        and(
          eq(ledgerTransactions.accountId, t.accountId),
          eq(ledgerTransactions.accountSeq, t.seq + 1),
          sql`${ledgerTransactions.metadata} -> 'replaces' ->> 'transactionId' = ${t.reversesId}`,
        ),
      )
      .limit(1);
    if (rep) replacement = await getTransaction(db, ctx.shop.id, rep.id);
  }
  const last = replacement ?? t;
  return {
    brand: "KREDI" as const,
    shopName: shop!.name,
    customerName: acc!.displayName,
    transaction: t,
    original,
    replacement,
    previousBalanceMinor: minor.sub(t.balanceAfterMinor, t.effectMinor),
    newBalanceMinor: last.balanceAfterMinor,
    currency: "MAD" as const,
    account: { id: acc!.id, name: acc!.displayName, balanceMinor: acc!.balanceMinor, creditLimitMinor: acc!.creditLimitMinor },
    /** Settled = this payment brought the account to exactly zero. */
    settled: last.balanceAfterMinor === 0 && t.type === "payment",
  };
}

/** Sum of posted effects for an account, computed independently of the cache and the chain. */
export async function ledgerSum(db: Executor, accountId: string): Promise<number> {
  const [row] = await db
    .select({ s: sql<string>`coalesce(sum(${ledgerTransactions.effectMinor}), 0)` })
    .from(ledgerTransactions)
    .where(and(eq(ledgerTransactions.accountId, accountId), eq(ledgerTransactions.status, "posted")));
  return Number(row?.s ?? 0);
}

/** Chronological rows (seq ascending) for verification tools. */
export function chainRows(db: Executor, accountId: string, afterSeq = 0, limit = 1000) {
  return db
    .select({ seq: ledgerTransactions.accountSeq, effect: ledgerTransactions.effectMinor, after: ledgerTransactions.balanceAfterMinor })
    .from(ledgerTransactions)
    .where(and(eq(ledgerTransactions.accountId, accountId), gt(ledgerTransactions.accountSeq, afterSeq)))
    .orderBy(asc(ledgerTransactions.accountSeq))
    .limit(limit);
}
