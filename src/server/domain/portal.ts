import "server-only";
import { and, desc, eq } from "drizzle-orm";
import type { Locale } from "@/i18n/config";
import { configuredChannels, type Channel as NotificationChannel } from "@/integrations/messaging/channels";
import type { Db, Executor } from "../db/client";
import { customerAccounts, customers, disputes, ledgerTransactions, shops } from "../db/schema";
import { AppError } from "../errors";
import { requirePermission, type Actor, type MerchantContext } from "../auth/context";
import { emit } from "./events";
import { writeAudit } from "./audit";
import { getTransaction, listAccountLedger, type LedgerFilter } from "./ledger";

/**
 * Customer-facing reads. A customer is identified by the phone number they
 * verified with OTP; they can only see accounts attached to that phone, and
 * every write a customer can make is limited to disputes (never balances).
 */
export async function listMyAccounts(db: Executor, actor: Actor) {
  return db
    .select({
      id: customerAccounts.id,
      shopId: customerAccounts.shopId,
      shopName: shops.name,
      name: customerAccounts.displayName,
      balanceMinor: customerAccounts.balanceMinor,
      creditLimitMinor: customerAccounts.creditLimitMinor,
      status: customerAccounts.status,
      updatedAt: customerAccounts.updatedAt,
      lastPaymentAt: customerAccounts.lastPaymentAt,
    })
    .from(customerAccounts)
    .innerJoin(customers, eq(customers.id, customerAccounts.customerId))
    .innerJoin(shops, eq(shops.id, customerAccounts.shopId))
    .where(eq(customers.phone, actor.phone))
    .orderBy(shops.name);
}

export async function requireOwnAccount(db: Executor, actor: Actor, accountId: string) {
  const accounts = await listMyAccounts(db, actor);
  const account = accounts.find((a) => a.id === accountId);
  if (!account) throw new AppError("NOT_FOUND");
  return account;
}

export async function myLedger(
  db: Executor,
  actor: Actor,
  accountId: string,
  opts: { filter?: LedgerFilter; beforeSeq?: number; limit?: number } = {},
) {
  const a = await requireOwnAccount(db, actor, accountId);
  const page = await listAccountLedger(db, { shopId: a.shopId, accountId: a.id }, opts);
  return { ...page, items: page.items.map(stripInternal) };
}

export async function myTransaction(db: Executor, actor: Actor, accountId: string, transactionId: string) {
  const a = await requireOwnAccount(db, actor, accountId);
  const t = await getTransaction(db, a.shopId, transactionId);
  if (t.accountId !== a.id) throw new AppError("NOT_FOUND");
  const [open] = await db
    .select({ id: disputes.id })
    .from(disputes)
    .where(and(eq(disputes.transactionId, t.id), eq(disputes.status, "open")))
    .limit(1);
  return { account: a, transaction: stripInternal(t), disputed: Boolean(open) };
}

/** Customers see who recorded a line (first name) but not internal correction notes. */
function stripInternal<T extends { reason: string | null }>(t: T): T {
  return { ...t, reason: t.reason?.split(":")[0] ?? null };
}

export async function openDispute(
  db: Db,
  actor: Actor,
  accountId: string,
  transactionId: string,
  input: { reason: string; comment?: string },
) {
  const a = await requireOwnAccount(db, actor, accountId);
  const [t] = await db
    .select({ id: ledgerTransactions.id })
    .from(ledgerTransactions)
    .where(and(eq(ledgerTransactions.id, transactionId), eq(ledgerTransactions.accountId, a.id)))
    .limit(1);
  if (!t) throw new AppError("NOT_FOUND");
  return db.transaction(async (tx) => {
    const [d] = await tx
      .insert(disputes)
      .values({
        shopId: a.shopId,
        accountId: a.id,
        transactionId: t.id,
        openedBy: actor.userId,
        reason: input.reason,
        comment: input.comment ?? null,
      })
      .returning({ id: disputes.id });
    await writeAudit(tx, {
      shopId: a.shopId,
      actorUserId: actor.userId,
      action: "dispute.opened",
      entityType: "ledger_transaction",
      entityId: t.id,
      requestId: actor.requestId,
      metadata: { disputeId: d!.id, reason: input.reason },
    });
    await emit(tx, { shopId: a.shopId, type: "DisputeOpened", aggregateType: "dispute", aggregateId: d!.id, payload: { transactionId: t.id, reason: input.reason } });
    return { id: d!.id, status: "open" as const };
  });
}

/**
 * The customer's own message preferences (Phase 4 §33). Keyed by the phone
 * they verified, so a customer can only ever change their own row. Opting out
 * stops transactional SMS from every shop; KREDI sends no marketing at all.
 */
export async function getMyPreferences(db: Executor, actor: Actor) {
  const [row] = await db
    .select({ smsOptOut: customers.smsOptOut, whatsappOptIn: customers.whatsappOptIn, preferredLocale: customers.preferredLocale, preferredChannel: customers.preferredChannel })
    .from(customers)
    .where(eq(customers.phone, actor.phone))
    .limit(1);
  // Only channels that are actually configured are offered (Phase 5 §27).
  return row ? { ...row, availableChannels: configuredChannels() } : null;
}

export async function updateMyPreferences(db: Db, actor: Actor, input: { smsOptOut?: boolean; locale?: Locale; channel?: NotificationChannel }) {
  const set: Partial<typeof customers.$inferInsert> = {};
  if (input.smsOptOut !== undefined) set.smsOptOut = input.smsOptOut;
  if (input.locale !== undefined) set.preferredLocale = input.locale;
  if (input.channel !== undefined) {
    if (!configuredChannels().includes(input.channel)) throw new AppError("VALIDATION", { fields: { channel: "unavailable" } });
    set.preferredChannel = input.channel;
  }
  if (!Object.keys(set).length) return getMyPreferences(db, actor);
  const [row] = await db.update(customers).set(set).where(eq(customers.phone, actor.phone)).returning({ id: customers.id });
  if (!row) throw new AppError("NOT_FOUND");
  await writeAudit(db, {
    shopId: null,
    actorUserId: actor.userId,
    action: "customer.preferences_changed",
    entityType: "customer",
    entityId: row.id,
    requestId: actor.requestId,
    metadata: set,
  });
  return getMyPreferences(db, actor);
}

/** Latest payment on one of the customer's own accounts (customer dashboard). */
export async function myLatestPayment(db: Executor, actor: Actor, accountId: string) {
  const a = await requireOwnAccount(db, actor, accountId);
  const page = await listAccountLedger(db, { shopId: a.shopId, accountId: a.id }, { filter: "payments", limit: 5 });
  const p = page.items.find((x) => x.status !== "reversed");
  return p ? { amountMinor: p.amountMinor, postedAt: p.postedAt } : null;
}

/** Merchant side: open disputes for the shop, newest first. */
export async function listShopOpenDisputes(db: Executor, shopId: string) {
  return db
    .select({
      id: disputes.id,
      accountId: disputes.accountId,
      transactionId: disputes.transactionId,
      reason: disputes.reason,
      comment: disputes.comment,
      createdAt: disputes.createdAt,
      accountName: customerAccounts.displayName,
      amountMinor: ledgerTransactions.amountMinor,
    })
    .from(disputes)
    .innerJoin(customerAccounts, eq(customerAccounts.id, disputes.accountId))
    .innerJoin(ledgerTransactions, eq(ledgerTransactions.id, disputes.transactionId))
    .where(and(eq(disputes.shopId, shopId), eq(disputes.status, "open")))
    .orderBy(desc(disputes.createdAt))
    .limit(50);
}

/**
 * Merchant side of a dispute: open → under_review → resolved | rejected.
 * Changing a dispute never changes money; a financial fix is a separate,
 * explicit reversal. Owner/manager only (same permission as corrections).
 */
const DISPUTE_TRANSITIONS: Record<string, readonly string[]> = {
  open: ["under_review", "resolved", "rejected"],
  under_review: ["resolved", "rejected"],
  resolved: [],
  rejected: [],
};

export async function updateDisputeStatus(
  db: Db,
  ctx: MerchantContext,
  disputeId: string,
  input: { status: "under_review" | "resolved" | "rejected"; resolution?: string },
) {
  await requirePermission(db, ctx, "tx.reverse");
  return db.transaction(async (tx) => {
    const [d] = await tx
      .select()
      .from(disputes)
      .where(and(eq(disputes.id, disputeId), eq(disputes.shopId, ctx.shop.id)))
      .for("update")
      .limit(1);
    if (!d) throw new AppError("NOT_FOUND");
    if (!DISPUTE_TRANSITIONS[d.status]!.includes(input.status)) throw new AppError("CONFLICT", { from: d.status, to: input.status });
    await tx.update(disputes).set({ status: input.status, resolution: input.resolution ?? d.resolution }).where(eq(disputes.id, d.id));
    await writeAudit(tx, {
      shopId: ctx.shop.id,
      actorUserId: ctx.userId,
      action: "dispute.status_changed",
      entityType: "dispute",
      entityId: d.id,
      requestId: ctx.requestId,
      metadata: { from: d.status, to: input.status, transactionId: d.transactionId },
    });
    await emit(tx, { shopId: ctx.shop.id, type: "DisputeStatusChanged", aggregateType: "dispute", aggregateId: d.id, payload: { from: d.status, to: input.status } });
    return { id: d.id, status: input.status };
  });
}
