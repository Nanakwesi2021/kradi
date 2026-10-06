import "server-only";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Db, Executor } from "../db/client";
import { accountingAccounts, accountingPeriods, journalEntries, journalLines, reconciliationExceptions } from "../db/schema";
import { AppError } from "../errors";
import { newReference } from "../secret";
import { currentContext } from "../observability/context";
import { inc } from "../metrics";
import type { Actor } from "../auth/context";
import { requireAdminPermission } from "../admin/core";
import { writeAudit } from "../domain/audit";
import { assertMinor, sum } from "./money";
import { assertTransition, PERIOD_TRANSITIONS } from "./state";

/**
 * Clearing journal: double entry for Domain D (Phase 17 §8–§9, §25).
 *
 * It is NOT the customer credit ledger (Domain A: what a customer owes a
 * merchant) and it is NOT KREDI's books. It tracks, per merchant, money
 * that moves between a payment provider and that merchant:
 *
 *   provider_receivable   (debit)  the provider owes the merchant (captured, not yet paid out)
 *   merchant_collections  (credit) money collected online for the merchant (captures − refunds)
 *   provider_fees         (debit)  fees the provider kept
 *   merchant_settled_funds(debit)  paid out by the provider to the merchant's bank (as reported)
 *   settlement_adjustments(debit/credit) explained differences, approved
 *   platform_revenue      (credit) KREDI's own revenue — exists, unused (no KREDI fee is active)
 *
 * Postings (derived by the finance job from verified source records, never
 * from a client or a UI number):
 *   payment verified G       Dr provider_receivable G    / Cr merchant_collections G
 *   refund completed R       Dr merchant_collections R   / Cr provider_receivable R
 *   settlement item fee F    Dr provider_fees F          / Cr provider_receivable F
 *   batch settled, net N>0   Dr merchant_settled_funds N / Cr provider_receivable N
 * When a payment is captured, fee'd and settled, its provider_receivable nets
 * to 0; what remains open is money the provider still owes (delayed settlement).
 *
 * Guarantees enforced by the DATABASE: Σ debits = Σ credits per entry and ≥ 2
 * lines (deferred constraint trigger at commit); entries and lines immutable;
 * one entry per dedupe key; one reversal per entry; no posting into a closing
 * or closed period. Corrections are reversal entries.
 */
export type AccountKind = "provider_receivable" | "merchant_collections" | "provider_fees" | "merchant_settled_funds" | "settlement_adjustments" | "platform_revenue";
const NORMAL: Record<AccountKind, "debit" | "credit"> = {
  provider_receivable: "debit",
  merchant_collections: "credit",
  provider_fees: "debit",
  merchant_settled_funds: "debit",
  settlement_adjustments: "debit",
  platform_revenue: "credit",
};

export interface AccountRef {
  kind: AccountKind;
  merchantId?: string;
  provider?: string;
}

export function accountCode(a: AccountRef): string {
  if (a.kind === "platform_revenue") return "platform_revenue";
  if (!a.merchantId) throw new AppError("VALIDATION", { fields: { account: "merchant_required" } });
  return a.kind === "merchant_collections" ? `${a.kind}:${a.merchantId}` : `${a.kind}:${a.provider ?? "none"}:${a.merchantId}`;
}

async function accountId(db: Executor, a: AccountRef): Promise<string> {
  const code = accountCode(a);
  await db
    .insert(accountingAccounts)
    .values({ code, kind: a.kind, normalSide: NORMAL[a.kind], ownerType: a.kind === "platform_revenue" ? "platform" : "merchant", merchantId: a.kind === "platform_revenue" ? null : a.merchantId!, provider: a.provider ?? null })
    .onConflictDoNothing();
  const [row] = await db.select({ id: accountingAccounts.id }).from(accountingAccounts).where(eq(accountingAccounts.code, code)).limit(1);
  return row!.id;
}

export interface Line {
  account: AccountRef;
  side: "debit" | "credit";
  amountMinor: number;
}
export interface EntryInput {
  dedupeKey: string;
  sourceType: "payment" | "refund" | "settlement_batch" | "settlement_item" | "settlement_adjustment" | "reversal";
  sourceId: string;
  description: string;
  lines: Line[];
  createdBy?: string | null;
  reversesEntryId?: string;
}

/** Posts one balanced entry, idempotently (same dedupe key → the existing entry). Call inside a transaction. */
export async function postEntry(tx: Executor, e: EntryInput): Promise<{ id: string; reference: string; created: boolean }> {
  for (const l of e.lines) assertMinor(l.amountMinor, "lineAmount");
  const debits = sum(e.lines.filter((l) => l.side === "debit").map((l) => l.amountMinor));
  const credits = sum(e.lines.filter((l) => l.side === "credit").map((l) => l.amountMinor));
  if (e.lines.length < 2 || debits !== credits) throw new AppError("VALIDATION", { fields: { journal: "unbalanced" }, debits, credits });
  const [entry] = await tx
    .insert(journalEntries)
    .values({
      reference: newReference("JE"),
      dedupeKey: e.dedupeKey,
      sourceType: e.sourceType,
      sourceId: e.sourceId,
      description: e.description.slice(0, 300),
      reversesEntryId: e.reversesEntryId ?? null,
      correlationId: currentContext()?.requestId ?? null,
      createdBy: e.createdBy ?? null,
    })
    .onConflictDoNothing({ target: journalEntries.dedupeKey })
    .returning({ id: journalEntries.id, reference: journalEntries.reference });
  if (!entry) {
    const [existing] = await tx.select({ id: journalEntries.id, reference: journalEntries.reference }).from(journalEntries).where(eq(journalEntries.dedupeKey, e.dedupeKey)).limit(1);
    return { ...existing!, created: false };
  }
  for (const l of e.lines) {
    await tx.insert(journalLines).values({ entryId: entry.id, accountId: await accountId(tx, l.account), side: l.side, amountMinor: l.amountMinor });
  }
  inc("finance_journal_posted");
  return { ...entry, created: true };
}

/** A correction is a new entry with every side swapped, linked to the original (at most one reversal). */
export async function reverseEntry(db: Db, actor: Actor, entryId: string, reason: string) {
  requireAdminPermission(actor, "finance.reconcile");
  if (!reason?.trim()) throw new AppError("VALIDATION", { fields: { reason: "required" } });
  return db.transaction(async (tx) => {
    const [orig] = await tx.select().from(journalEntries).where(eq(journalEntries.id, entryId)).limit(1);
    if (!orig) throw new AppError("NOT_FOUND");
    if (orig.reversesEntryId) throw new AppError("CANNOT_REVERSE");
    const lines = await tx
      .select({ side: journalLines.side, amountMinor: journalLines.amountMinor, kind: accountingAccounts.kind, merchantId: accountingAccounts.merchantId, provider: accountingAccounts.provider })
      .from(journalLines)
      .innerJoin(accountingAccounts, eq(accountingAccounts.id, journalLines.accountId))
      .where(eq(journalLines.entryId, orig.id));
    const r = await postEntry(tx, {
      dedupeKey: `reversal:${orig.id}`,
      sourceType: "reversal",
      sourceId: orig.id,
      description: `Reversal of ${orig.reference}: ${reason.trim()}`,
      reversesEntryId: orig.id,
      createdBy: actor.userId,
      lines: lines.map((l) => ({ account: { kind: l.kind as AccountKind, merchantId: l.merchantId ?? undefined, provider: l.provider ?? undefined }, side: l.side === "debit" ? "credit" : "debit", amountMinor: l.amountMinor })),
    });
    if (!r.created) throw new AppError("ALREADY_REVERSED");
    await writeAudit(tx, { shopId: null, actorUserId: actor.userId, action: "finance.journal_reversed", entityType: "journal_entry", entityId: orig.id, requestId: actor.requestId, metadata: { reference: orig.reference, reversal: r.reference, reason: reason.trim() } });
    return r;
  });
}

/** Balance per account (debit − credit) and the global check Σ debits = Σ credits. */
export async function trialBalance(db: Executor, opts: { merchantId?: string; upTo?: Date } = {}) {
  const rows = (await db.execute(sql`
    select a.code, a.kind, a.merchant_id as "merchantId", a.provider,
      coalesce(sum(l.amount_minor) filter (where l.side = 'debit'), 0)::text as debits,
      coalesce(sum(l.amount_minor) filter (where l.side = 'credit'), 0)::text as credits
    from accounting_accounts a
    join journal_lines l on l.account_id = a.id
    join journal_entries e on e.id = l.entry_id
    where true ${opts.merchantId ? sql`and a.merchant_id = ${opts.merchantId}` : sql``} ${opts.upTo ? sql`and e.posted_at < ${opts.upTo.toISOString()}::timestamptz` : sql``}
    group by a.id order by a.code`)) as unknown as { rows: { code: string; kind: string; merchantId: string | null; provider: string | null; debits: string; credits: string }[] };
  const accounts = rows.rows.map((r) => ({ ...r, debits: Number(r.debits), credits: Number(r.credits), balanceMinor: Number(r.debits) - Number(r.credits) }));
  const totalDebits = sum(accounts.map((a) => a.debits));
  const totalCredits = sum(accounts.map((a) => a.credits));
  return { accounts, totalDebits, totalCredits, balanced: totalDebits === totalCredits };
}

// ---------------------------------------------------------------- periods (§25, §50)

async function setPeriod(db: Db, actor: Actor, period: string, to: "closing" | "closed" | "open") {
  requireAdminPermission(actor, "finance.configure");
  if (!/^\d{4}-\d{2}$/.test(period)) throw new AppError("VALIDATION", { fields: { period: "YYYY-MM" } });
  const thisMonth = new Date().toISOString().slice(0, 7);
  if (period >= thisMonth) throw new AppError("VALIDATION", { fields: { period: "not_ended" } });
  return db.transaction(async (tx) => {
    await tx.insert(accountingPeriods).values({ period }).onConflictDoNothing();
    const [p] = await tx.select().from(accountingPeriods).where(eq(accountingPeriods.period, period)).for("update");
    assertTransition(PERIOD_TRANSITIONS, p!.status, to, "accounting_period");
    let evidence: Record<string, unknown> | null = p!.evidence as Record<string, unknown> | null;
    if (to === "closed") {
      const end = new Date(`${period}-01T00:00:00Z`);
      end.setUTCMonth(end.getUTCMonth() + 1);
      const tb = await trialBalance(tx, { upTo: end });
      if (!tb.balanced) throw new AppError("INVALID_STATE", { reason: "trial_balance_unbalanced" });
      const [open] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(reconciliationExceptions)
        .where(and(inArray(reconciliationExceptions.status, ["open", "investigating", "escalated"]), inArray(reconciliationExceptions.severity, ["critical", "high"]), sql`${reconciliationExceptions.createdAt} < ${end.toISOString()}::timestamptz`));
      if ((open?.n ?? 0) > 0) throw new AppError("INVALID_STATE", { reason: "open_exceptions", count: open!.n });
      const [entries] = await tx.select({ n: sql<number>`count(*)::int` }).from(journalEntries).where(sql`${journalEntries.postedAt} < ${end.toISOString()}::timestamptz and to_char(${journalEntries.postedAt} at time zone 'UTC', 'YYYY-MM') = ${period}`);
      evidence = { closedAt: new Date().toISOString(), entriesInPeriod: entries?.n ?? 0, totalDebits: tb.totalDebits, totalCredits: tb.totalCredits, accounts: tb.accounts.length, openHighExceptions: 0 };
    }
    await tx
      .update(accountingPeriods)
      .set({ status: to, ...(to === "closing" ? { closingStartedAt: new Date() } : {}), ...(to === "closed" ? { closedAt: new Date(), closedBy: actor.userId, evidence } : {}) })
      .where(eq(accountingPeriods.id, p!.id));
    await writeAudit(tx, { shopId: null, actorUserId: actor.userId, action: to === "closing" ? "finance.period_closing" : to === "closed" ? "finance.period_closed" : "finance.period_reopened", entityType: "accounting_period", entityId: p!.id, requestId: actor.requestId, metadata: { period, from: p!.status, to, evidence } });
    return { period, status: to, evidence };
  });
}

export const startPeriodClose = (db: Db, actor: Actor, period: string) => setPeriod(db, actor, period, "closing");
export const closePeriod = (db: Db, actor: Actor, period: string) => setPeriod(db, actor, period, "closed");
export const reopenPeriod = (db: Db, actor: Actor, period: string) => setPeriod(db, actor, period, "open");

export async function listPeriods(db: Executor) {
  return db.select().from(accountingPeriods).orderBy(asc(accountingPeriods.period)).limit(60);
}
