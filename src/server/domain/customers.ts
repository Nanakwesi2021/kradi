import "server-only";
import { evaluateReminder } from "../intelligence/reminders";
import { and, asc, desc, eq, gt, ilike, isNotNull, isNull, like, lt, or, sql, type SQL } from "drizzle-orm";
import { findByReference, looksLikeReference } from "./ledger";
import type { CreateCustomerInput, UpdateCustomerInput } from "@/lib/validation";
import { foldName, namesLookAlike } from "@/lib/search";
import type { Db, Executor } from "../db/client";
import { customerAccounts, customers } from "../db/schema";
import { AppError, isUniqueViolation } from "../errors";
import { requireActiveShop, requirePermission, type MerchantContext } from "../auth/context";
import { writeAudit } from "./audit";
import { enqueueNotification } from "./notifications";
import { emit } from "./events";
import { track } from "./analytics";

export type AccountStatusLabel = "up_to_date" | "settled" | "near_limit" | "limit_reached" | "over_limit" | "overdue" | "suspended";

export interface AccountSummary {
  id: string;
  name: string;
  phone: string;
  notes: string | null;
  balanceMinor: number;
  creditLimitMinor: number | null;
  status: "active" | "suspended" | "closed";
  label: AccountStatusLabel;
  lastPaymentAt: string | null;
  lastActivityAt: string | null;
  createdAt: string;
}

const DAY_MS = 86_400_000;

/**
 * Status shown next to a customer, always as a word and an icon (never colour
 * alone). Integer maths only (80 % = balance*5 >= limit*4). Order matters:
 * restriction first, then the most urgent money state.
 */
export function accountLabel(
  a: { balanceMinor: number; creditLimitMinor: number | null; status: string; lastPaymentAt: Date | null; createdAt: Date },
  overdueAfterDays: number,
  now = Date.now(),
): AccountStatusLabel {
  if (a.status !== "active") return "suspended";
  const limit = a.creditLimitMinor;
  if (limit !== null && a.balanceMinor > limit) return "over_limit";
  const since = (a.lastPaymentAt ?? a.createdAt).getTime();
  if (a.balanceMinor > 0 && now - since > overdueAfterDays * DAY_MS) return "overdue";
  if (limit !== null && limit > 0 && a.balanceMinor === limit) return "limit_reached";
  if (limit !== null && limit > 0 && a.balanceMinor * 5 >= limit * 4) return "near_limit";
  if (a.balanceMinor === 0) return "settled";
  return "up_to_date";
}

const columns = {
  account: customerAccounts,
  phone: customers.phone,
};

function toSummary(r: { account: typeof customerAccounts.$inferSelect; phone: string }, overdueAfterDays: number): AccountSummary {
  const a = r.account;
  return {
    id: a.id,
    name: a.displayName,
    phone: r.phone,
    notes: a.notes,
    balanceMinor: a.balanceMinor,
    creditLimitMinor: a.creditLimitMinor,
    status: a.status,
    label: accountLabel(a, overdueAfterDays),
    lastPaymentAt: a.lastPaymentAt?.toISOString() ?? null,
    lastActivityAt: a.lastActivityAt?.toISOString() ?? null,
    createdAt: a.createdAt.toISOString(),
  };
}

export async function createCustomer(
  db: Db,
  ctx: MerchantContext,
  input: Omit<CreateCustomerInput, "allowSimilar"> & { allowSimilar?: boolean; operationId?: string },
): Promise<AccountSummary & { replayed?: boolean }> {
  requireActiveShop(ctx);
  await requirePermission(db, ctx, "customer.create");
  // Phase 6: a customer created offline carries its operation id. A retried
  // sync (response lost, two tabs) returns the account it already created.
  if (input.operationId) {
    const prev = await findByOperationId(db, ctx, input.operationId);
    if (prev) {
      if (prev.phone !== input.phone) throw new AppError("IDEMPOTENCY_MISMATCH");
      return { ...prev, replayed: true };
    }
  }
  const limit = input.creditLimitMinor === undefined ? ctx.shop.defaultCreditLimitMinor : input.creditLimitMinor;
  if (limit !== null) await requireLimitPermissionIfCustom(db, ctx, input.creditLimitMinor, limit);

  // Phase 1 §11.5. Same phone in this shop: hard stop (unique index below).
  // Similar name with another phone: soft stop until the merchant confirms.
  const samePhone = await findByPhone(db, ctx, input.phone);
  if (samePhone) throw duplicate(samePhone);
  if (!input.allowSimilar) {
    const similar = await findSimilarNames(db, ctx, input.name);
    if (similar.length) {
      throw new AppError("SIMILAR_CUSTOMER", {
        candidates: similar.map((a) => ({ id: a.id, name: a.name, phoneEnd: a.phone.slice(-4), balanceMinor: a.balanceMinor })),
      });
    }
  }

  try {
    const created = await db.transaction(async (tx) => {
      const [person] = await tx
        .insert(customers)
        .values({ phone: input.phone, preferredLocale: input.language ?? null })
        // A person already known keeps the language they (or a first shop) chose.
        .onConflictDoUpdate({ target: customers.phone, set: { preferredLocale: sql`coalesce(${customers.preferredLocale}, excluded.preferred_locale)` } })
        .returning();
      const [account] = await tx
        .insert(customerAccounts)
        .values({
          shopId: ctx.shop.id,
          customerId: person!.id,
          displayName: input.name,
          nameSearch: foldName(input.name),
          notes: input.notes || null,
          creditLimitMinor: limit,
          createdBy: ctx.userId,
          clientOperationId: input.operationId ?? null,
        })
        .returning();
      await writeAudit(tx, {
        shopId: ctx.shop.id,
        actorUserId: ctx.userId,
        action: "customer.created",
        entityType: "customer_account",
        entityId: account!.id,
        requestId: ctx.requestId,
        metadata: { creditLimitMinor: limit, similarConfirmed: Boolean(input.allowSimilar) },
      });
      // The welcome message is produced from this event (notifications.ts).
      await emit(tx, {
        shopId: ctx.shop.id,
        type: "CustomerCreated",
        aggregateType: "customer_account",
        aggregateId: account!.id,
        payload: { notifyRequested: Boolean(input.notify && ctx.shop.notifyCustomers), locale: ctx.locale },
      });
      return toSummary({ account: account!, phone: person!.phone }, ctx.shop.overdueAfterDays);
    });
    await track(db, "customer_created", ctx, { similar_confirmed: Boolean(input.allowSimilar), with_notes: Boolean(input.notes) });
    return created;
  } catch (e) {
    if (input.operationId && isUniqueViolation(e, "accounts_shop_client_op_uq")) {
      // The same operation won a concurrent race (two tabs, two workers).
      const prev = await findByOperationId(db, ctx, input.operationId);
      if (prev && prev.phone === input.phone) return { ...prev, replayed: true };
      throw new AppError("IDEMPOTENCY_MISMATCH");
    }
    if (isUniqueViolation(e, "accounts_shop_customer_uq")) {
      const existing = await findByPhone(db, ctx, input.phone);
      throw duplicate(existing);
    }
    throw e;
  }
}

function duplicate(existing: AccountSummary | null) {
  return new AppError("DUPLICATE_CUSTOMER", {
    existing: existing ? { id: existing.id, name: existing.name, balanceMinor: existing.balanceMinor } : null,
  });
}

export async function findByOperationId(db: Executor, ctx: MerchantContext, operationId: string): Promise<AccountSummary | null> {
  const [row] = await db
    .select(columns)
    .from(customerAccounts)
    .innerJoin(customers, eq(customers.id, customerAccounts.customerId))
    .where(and(eq(customerAccounts.shopId, ctx.shop.id), eq(customerAccounts.clientOperationId, operationId)))
    .limit(1);
  return row ? toSummary(row, ctx.shop.overdueAfterDays) : null;
}

async function findByPhone(db: Executor, ctx: MerchantContext, phone: string): Promise<AccountSummary | null> {
  const [row] = await db
    .select(columns)
    .from(customerAccounts)
    .innerJoin(customers, eq(customers.id, customerAccounts.customerId))
    .where(and(eq(customerAccounts.shopId, ctx.shop.id), eq(customers.phone, phone)))
    .limit(1);
  return row ? toSummary(row, ctx.shop.overdueAfterDays) : null;
}

/**
 * Accounts of this shop whose name looks like `name` (Phase 1 §11.5). The
 * candidate set is narrowed in SQL on the folded first word, then scored in
 * memory, so it stays cheap with thousands of customers.
 */
export async function findSimilarNames(db: Executor, ctx: MerchantContext, name: string, limit = 3): Promise<AccountSummary[]> {
  await requirePermission(db, ctx, "customer.read");
  const folded = foldName(name);
  const first = folded.split(" ")[0] ?? "";
  if (first.length < 2) return [];
  const prefix = escapeLike(first.slice(0, 2));
  const rows = await db
    .select(columns)
    .from(customerAccounts)
    .innerJoin(customers, eq(customers.id, customerAccounts.customerId))
    .where(and(eq(customerAccounts.shopId, ctx.shop.id), or(like(customerAccounts.nameSearch, `${prefix}%`), like(customerAccounts.nameSearch, `% ${prefix}%`))))
    .limit(200);
  return rows
    .filter((r) => namesLookAlike(r.account.displayName, name))
    .slice(0, limit)
    .map((r) => toSummary(r, ctx.shop.overdueAfterDays));
}

/** Staff may only use the shop default; any other limit needs limit.change. */
async function requireLimitPermissionIfCustom(db: Executor, ctx: MerchantContext, requested: number | null | undefined, effective: number | null) {
  if (requested !== undefined && effective !== ctx.shop.defaultCreditLimitMinor) {
    await requirePermission(db, ctx, "limit.change");
  }
}

export async function getAccount(db: Executor, ctx: MerchantContext, accountId: string): Promise<AccountSummary> {
  await requirePermission(db, ctx, "customer.read");
  const [row] = await db
    .select(columns)
    .from(customerAccounts)
    .innerJoin(customers, eq(customers.id, customerAccounts.customerId))
    .where(and(eq(customerAccounts.id, accountId), eq(customerAccounts.shopId, ctx.shop.id)))
    .limit(1);
  if (!row) throw new AppError("NOT_FOUND");
  return toSummary(row, ctx.shop.overdueAfterDays);
}

export type AccountFilter = "owing" | "overdue" | "near_limit" | "all";

function filterSql(ctx: MerchantContext, filter: AccountFilter): SQL | undefined {
  const owing = gt(customerAccounts.balanceMinor, 0);
  switch (filter) {
    case "owing":
      return owing;
    case "overdue": {
      const cutoff = new Date(Date.now() - ctx.shop.overdueAfterDays * DAY_MS);
      return and(
        owing,
        or(
          lt(customerAccounts.lastPaymentAt, cutoff),
          and(isNull(customerAccounts.lastPaymentAt), lt(customerAccounts.createdAt, cutoff)),
        ),
      );
    }
    case "near_limit":
      return and(
        isNotNull(customerAccounts.creditLimitMinor),
        gt(customerAccounts.creditLimitMinor, 0),
        sql`${customerAccounts.balanceMinor} * 5 >= ${customerAccounts.creditLimitMinor} * 4`,
      );
    case "all":
      return undefined;
  }
}

function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

type Cursor = { k: "b"; b: number; id: string } | { k: "n"; n: string; id: string };
const encodeCursor = (c: Cursor) => Buffer.from(JSON.stringify(c)).toString("base64url");
function decodeCursor(raw: string | undefined): Cursor | null {
  if (!raw || raw.length > 400) return null;
  try {
    const c = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as Cursor;
    if (c.k === "b" && Number.isSafeInteger(c.b) && /^[0-9a-f-]{36}$/.test(c.id)) return c;
    if (c.k === "n" && typeof c.n === "string" && /^[0-9a-f-]{36}$/.test(c.id)) return c;
  } catch {
    // malformed cursor → first page
  }
  return null;
}

/**
 * Tenant-scoped, indexed search by name, phone digits or transaction
 * reference. Keyset pagination: without a query, ordered by balance desc then
 * id desc (index order); with a query, by name then id. Never returns another shop's rows.
 */
export async function searchAccounts(
  db: Executor,
  ctx: MerchantContext,
  opts: { q?: string; filter?: AccountFilter; cursor?: string; limit?: number },
) {
  await requirePermission(db, ctx, "customer.read");
  const limit = Math.min(opts.limit ?? 20, 50);
  const q = opts.q?.trim();

  if (q && looksLikeReference(q)) {
    try {
      const t = await findByReference(db, ctx, q);
      return { items: [await getAccount(db, ctx, t.accountId)], nextCursor: null, matchedReference: t.reference };
    } catch (e) {
      if (!(e instanceof AppError && e.code === "NOT_FOUND")) throw e;
      return { items: [], nextCursor: null, matchedReference: null };
    }
  }

  const conds: (SQL | undefined)[] = [eq(customerAccounts.shopId, ctx.shop.id), filterSql(ctx, opts.filter ?? "all")];
  if (q) {
    const digits = q.replace(/\D/g, "");
    const byName = like(customerAccounts.nameSearch, `%${escapeLike(foldName(q))}%`);
    conds.push(digits.length >= 3 ? or(byName, ilike(customers.phone, `%${digits.replace(/^0/, "")}%`)) : byName);
  }
  const cursor = decodeCursor(opts.cursor);
  if (cursor?.k === "b" && !q) {
    // (balance desc, id desc): a backward scan of accounts_shop_balance_idx, no sort step.
    conds.push(or(lt(customerAccounts.balanceMinor, cursor.b), and(eq(customerAccounts.balanceMinor, cursor.b), lt(customerAccounts.id, cursor.id))));
  } else if (cursor?.k === "n" && q) {
    conds.push(or(gt(customerAccounts.displayName, cursor.n), and(eq(customerAccounts.displayName, cursor.n), gt(customerAccounts.id, cursor.id))));
  }
  const rows = await db
    .select(columns)
    .from(customerAccounts)
    .innerJoin(customers, eq(customers.id, customerAccounts.customerId))
    .where(and(...conds))
    .orderBy(...(q ? [asc(customerAccounts.displayName), asc(customerAccounts.id)] : [desc(customerAccounts.balanceMinor), desc(customerAccounts.id)]))
    .limit(limit + 1);
  const items = rows.slice(0, limit).map((r) => toSummary(r, ctx.shop.overdueAfterDays));
  const last = rows.length > limit ? rows[limit - 1]!.account : null;
  const nextCursor = last ? encodeCursor(q ? { k: "n", n: last.displayName, id: last.id } : { k: "b", b: last.balanceMinor, id: last.id }) : null;
  return { items, nextCursor, matchedReference: null as string | null };
}

export async function recentAccounts(db: Executor, ctx: MerchantContext, limit = 8) {
  await requirePermission(db, ctx, "customer.read");
  const rows = await db
    .select(columns)
    .from(customerAccounts)
    .innerJoin(customers, eq(customers.id, customerAccounts.customerId))
    .where(and(eq(customerAccounts.shopId, ctx.shop.id), eq(customerAccounts.status, "active")))
    .orderBy(sql`${customerAccounts.lastActivityAt} desc nulls last`, desc(customerAccounts.createdAt))
    .limit(limit);
  return rows.map((r) => toSummary(r, ctx.shop.overdueAfterDays));
}

export async function countByFilter(db: Executor, ctx: MerchantContext) {
  const f = (filter: AccountFilter) => {
    const w = filterSql(ctx, filter);
    return sql<number>`count(*) filter (where ${w ?? sql`true`})::int`;
  };
  const [row] = await db
    .select({ owing: f("owing"), overdue: f("overdue"), nearLimit: f("near_limit"), all: sql<number>`count(*)::int` })
    .from(customerAccounts)
    .where(eq(customerAccounts.shopId, ctx.shop.id));
  return row ?? { owing: 0, overdue: 0, nearLimit: 0, all: 0 };
}

/**
 * Name, note and restriction (owner/manager). Restricting an account stops
 * new credit only: payments are still accepted, so a customer can always pay
 * off what they owe. Never touches the balance.
 */
export async function updateCustomer(db: Db, ctx: MerchantContext, accountId: string, input: UpdateCustomerInput) {
  requireActiveShop(ctx);
  await requirePermission(db, ctx, "customer.update");
  await db.transaction(async (tx) => {
    const [before] = await tx
      .select()
      .from(customerAccounts)
      .where(and(eq(customerAccounts.id, accountId), eq(customerAccounts.shopId, ctx.shop.id)))
      .for("update")
      .limit(1);
    if (!before) throw new AppError("NOT_FOUND");
    if (before.status === "closed") throw new AppError("ACCOUNT_INACTIVE");
    const set: Partial<typeof customerAccounts.$inferInsert> = { updatedAt: new Date() };
    const changes: Record<string, unknown> = {};
    if (input.name !== undefined && input.name !== before.displayName) {
      set.displayName = input.name;
      set.nameSearch = foldName(input.name);
      changes.name = { before: before.displayName, after: input.name };
    }
    if (input.notes !== undefined && (input.notes || null) !== before.notes) {
      set.notes = input.notes || null;
      // The note text itself stays out of the audit metadata (it may be personal).
      changes.notes = { changed: true };
    }
    if (input.status !== undefined && input.status !== before.status) {
      set.status = input.status;
      changes.status = { before: before.status, after: input.status };
    }
    if (!Object.keys(changes).length) return;
    await tx.update(customerAccounts).set(set).where(eq(customerAccounts.id, accountId));
    await writeAudit(tx, {
      shopId: ctx.shop.id,
      actorUserId: ctx.userId,
      action: changes.status ? (input.status === "suspended" ? "customer.restricted" : "customer.reactivated") : "customer.updated",
      entityType: "customer_account",
      entityId: accountId,
      requestId: ctx.requestId,
      metadata: changes,
    });
  });
  return getAccount(db, ctx, accountId);
}

export async function updateCreditLimit(db: Db, ctx: MerchantContext, accountId: string, creditLimitMinor: number | null) {
  requireActiveShop(ctx);
  await requirePermission(db, ctx, "limit.change");
  return db.transaction(async (tx) => {
    const [before] = await tx
      .select()
      .from(customerAccounts)
      .where(and(eq(customerAccounts.id, accountId), eq(customerAccounts.shopId, ctx.shop.id)))
      .for("update")
      .limit(1);
    if (!before) throw new AppError("NOT_FOUND");
    await tx
      .update(customerAccounts)
      .set({ creditLimitMinor, updatedAt: new Date() })
      .where(eq(customerAccounts.id, accountId));
    await writeAudit(tx, {
      shopId: ctx.shop.id,
      actorUserId: ctx.userId,
      action: "credit_limit.changed",
      entityType: "customer_account",
      entityId: accountId,
      requestId: ctx.requestId,
      metadata: { before: before.creditLimitMinor, after: creditLimitMinor, balanceMinor: before.balanceMinor },
    });
    await emit(tx, {
      shopId: ctx.shop.id,
      type: "CreditLimitChanged",
      aggregateType: "customer_account",
      aggregateId: accountId,
      payload: { before: before.creditLimitMinor, after: creditLimitMinor, balanceMinor: before.balanceMinor },
    });
    return { creditLimitMinor, belowBalance: creditLimitMinor !== null && creditLimitMinor < before.balanceMinor };
  });
}

/**
 * Manual balance reminder. Queued in the outbox; the notification worker
 * delivers it. Since Phase 12 the deterministic reminder policy (cooldown,
 * 30-day maximum, quiet hours, opt-out) has the final word here too: a
 * merchant cannot send unlimited reminders by tapping repeatedly.
 */
export async function queueReminder(db: Db, ctx: MerchantContext, accountId: string) {
  requireActiveShop(ctx, { allowRestricted: true });
  await requirePermission(db, ctx, "reminder.send");
  const a = await getAccount(db, ctx, accountId);
  if (a.balanceMinor <= 0) throw new AppError("VALIDATION", { fields: { balance: "nothing_owed" } });
  const outcome = await db.transaction(async (tx) => {
    // One account at a time, so two quick taps cannot both pass the cooldown.
    await tx.execute(sql`select 1 from ${customerAccounts} where ${customerAccounts.id} = ${accountId} for update`);
    const decision = await evaluateReminder(tx, ctx.shop.id, accountId);
    if (!decision.allowed) return { blocked: decision };
    const id = await enqueueNotification(tx, {
      shopId: ctx.shop.id,
      recipientPhone: a.phone,
      template: "reminder",
      locale: ctx.locale,
      accountId,
      payload: { shop: ctx.shop.name, balanceMinor: a.balanceMinor, accountName: a.name },
    });
    await writeAudit(tx, {
      shopId: ctx.shop.id,
      actorUserId: ctx.userId,
      action: "reminder.queued",
      entityType: "customer_account",
      entityId: accountId,
      requestId: ctx.requestId,
      metadata: { notificationId: id },
    });
    return { queued: true as const };
  });
  if (outcome.blocked) {
    const d = outcome.blocked;
    await writeAudit(db, {
      shopId: ctx.shop.id,
      actorUserId: ctx.userId,
      action: "intelligence.reminder_blocked",
      entityType: "customer_account",
      entityId: accountId,
      requestId: ctx.requestId,
      metadata: { reasons: d.reasons, policyVersion: d.policyVersion, facts: d.facts },
    });
    throw new AppError("VALIDATION", { fields: { reminder: d.reasons[0]! }, reasons: d.reasons, lastReminderAt: d.facts.lastReminderAt });
  }
  return outcome;
}
