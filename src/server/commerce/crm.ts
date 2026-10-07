import "server-only";
import { and, desc, eq, gte, isNull, sql } from "drizzle-orm";
import { foldName } from "@/lib/search";
import type { Db, Executor } from "../db/client";
import { customerAccounts, customerNotes, customerTags, ledgerTransactions, networkConsents, notifications, customers, sales } from "../db/schema";
import { AppError } from "../errors";
import { requirePermission, type MerchantContext } from "../auth/context";
import { can } from "../auth/permissions";
import { writeAudit } from "../domain/audit";
import { requireFeature } from "./config";

/**
 * Merchant CRM (Phase 20 §26–§30, §78). Extends the shop's own customer
 * accounts — there is no second customer database. What a shop knows about
 * a person stays in that shop (every row is keyed by the account, which is
 * bound to the shop by a composite foreign key).
 *
 * Notes and tags exist to serve the customer (preferences, delivery, usual
 * order). They must never become an unofficial credit blacklist: credit
 * decisions use the credit limit and the ledger only. A closed vocabulary
 * guard refuses blacklist wording (refusals are audited); it is a guard, not
 * a proof, so notes are also visible to the customer's shop managers and
 * included in the customer's own data export.
 */

const BLACKLIST_PATTERNS: RegExp[] = [
  /black\s*-?\s*list/i,
  /liste\s+noire/i,
  /mauvais\s+payeur/i,
  /bad\s+payer/i,
  /ne\s+(pas|jamais)\s+(lui\s+)?(faire|donner|accorder)\s+(de\s+|du\s+)?cr[eé]dit/i,
  /no\s+(more\s+)?credit/i,
  /never\s+(give\s+)?credit/i,
  /\b(voleur|voleuse|escroc|arnaqueu[rs]e?|fraudeu[rs]e?|thief|scammer|fraudster)\b/i,
  /\bfraud(e)?\b/i,
  /لائحة\s*سوداء|القائمة\s*السوداء|اللائحة\s*الكحلة/,
  /ما\s*تسلف(ي)?(و)?ش|ما\s*تعطيوش\s*الكريدي|ما\s*تكريديش/,
  /شفار|نصاب|محتال/,
];
export function looksLikeBlacklist(text: string): boolean {
  const t = text.normalize("NFKC");
  return BLACKLIST_PATTERNS.some((r) => r.test(t));
}

async function ownAccount(db: Executor, ctx: MerchantContext, accountId: string) {
  const [a] = await db.select().from(customerAccounts).where(and(eq(customerAccounts.id, accountId), eq(customerAccounts.shopId, ctx.shop.id))).limit(1);
  if (!a) throw new AppError("NOT_FOUND");
  return a;
}

// ---------------------------------------------------------------- tags

export async function addTag(db: Db, ctx: MerchantContext, accountId: string, raw: string) {
  await requireFeature(db, ctx, "crm");
  await requirePermission(db, ctx, "crm.notes");
  await ownAccount(db, ctx, accountId);
  const tag = foldName(raw).replace(/[^\p{L}\p{N} _-]/gu, "").slice(0, 24).trim();
  if (!tag) throw new AppError("VALIDATION", { fields: { tag: "required" } });
  if (looksLikeBlacklist(tag)) {
    await writeAudit(db, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "commerce.customer_note_rejected", entityType: "customer_account", entityId: accountId, requestId: ctx.requestId, metadata: { kind: "tag" } });
    throw new AppError("VALIDATION", { fields: { tag: "not_allowed" } });
  }
  await db.insert(customerTags).values({ shopId: ctx.shop.id, accountId, tag, createdBy: ctx.userId }).onConflictDoNothing();
  await writeAudit(db, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "commerce.customer_tag_changed", entityType: "customer_account", entityId: accountId, requestId: ctx.requestId, metadata: { added: tag } });
  return listTags(db, ctx.shop.id, accountId);
}

export async function removeTag(db: Db, ctx: MerchantContext, accountId: string, tag: string) {
  await requireFeature(db, ctx, "crm");
  await requirePermission(db, ctx, "crm.notes");
  await ownAccount(db, ctx, accountId);
  await db.delete(customerTags).where(and(eq(customerTags.accountId, accountId), eq(customerTags.shopId, ctx.shop.id), eq(customerTags.tag, tag)));
  await writeAudit(db, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "commerce.customer_tag_changed", entityType: "customer_account", entityId: accountId, requestId: ctx.requestId, metadata: { removed: tag } });
  return listTags(db, ctx.shop.id, accountId);
}

async function listTags(db: Executor, shopId: string, accountId: string) {
  return (await db.select({ tag: customerTags.tag }).from(customerTags).where(and(eq(customerTags.accountId, accountId), eq(customerTags.shopId, shopId))).orderBy(customerTags.tag)).map((r) => r.tag);
}

// ---------------------------------------------------------------- notes

export async function addNote(db: Db, ctx: MerchantContext, accountId: string, input: { category: "preference" | "service" | "delivery" | "general"; body: string; visibility?: "staff" | "managers" }) {
  await requireFeature(db, ctx, "crm");
  await requirePermission(db, ctx, "crm.notes");
  await ownAccount(db, ctx, accountId);
  const body = input.body.trim();
  if (body.length < 1 || body.length > 500 || /[<>{}\u0000-\u0008]/.test(body)) throw new AppError("VALIDATION", { fields: { body: "1_500" } });
  if (looksLikeBlacklist(body)) {
    await writeAudit(db, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "commerce.customer_note_rejected", entityType: "customer_account", entityId: accountId, requestId: ctx.requestId, metadata: { kind: "note", category: input.category } });
    throw new AppError("VALIDATION", { fields: { body: "not_allowed" } });
  }
  const visibility = input.visibility === "managers" && can(ctx.role, "customer.update") ? "managers" : "staff";
  const [n] = await db.insert(customerNotes).values({ shopId: ctx.shop.id, accountId, category: input.category, body, visibility, createdBy: ctx.userId }).returning();
  await writeAudit(db, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "commerce.customer_note_added", entityType: "customer_account", entityId: accountId, requestId: ctx.requestId, metadata: { noteId: n!.id, category: input.category, visibility } });
  return n!;
}

/** Notes are never hard-deleted: deletion hides them and is audited (the row stays for accountability). */
export async function deleteNote(db: Db, ctx: MerchantContext, accountId: string, noteId: string) {
  await requireFeature(db, ctx, "crm");
  await requirePermission(db, ctx, "crm.notes");
  const [n] = await db.select().from(customerNotes).where(and(eq(customerNotes.id, noteId), eq(customerNotes.accountId, accountId), eq(customerNotes.shopId, ctx.shop.id), isNull(customerNotes.deletedAt))).limit(1);
  if (!n) throw new AppError("NOT_FOUND");
  if (n.createdBy !== ctx.userId && !can(ctx.role, "customer.update")) throw new AppError("FORBIDDEN", { reason: "not_author" });
  await db.update(customerNotes).set({ deletedAt: new Date(), deletedBy: ctx.userId }).where(eq(customerNotes.id, noteId));
  await writeAudit(db, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "commerce.customer_note_deleted", entityType: "customer_account", entityId: accountId, requestId: ctx.requestId, metadata: { noteId } });
  return { id: noteId, deleted: true };
}

// ---------------------------------------------------------------- segments (§28): behaviour in this shop only

export const SEGMENTS = ["new", "frequent", "high_frequency", "inactive", "outstanding_balance", "recently_repaid"] as const;
export type Segment = (typeof SEGMENTS)[number];
/**
 * Every segment is a fact about the relationship with THIS shop (dates,
 * counts, a balance the shop already sees). None uses personal attributes
 * (age, sex, origin, religion, neighbourhood, language) and none ranks
 * people by risk: there is no "risky" or "bad" segment, by design.
 */
const SEGMENT_SQL: Record<Segment, ReturnType<typeof sql>> = {
  new: sql`a.created_at >= now() - interval '30 days'`,
  frequent: sql`(select count(*) from sales s where s.account_id = a.id and s.status in ('completed','partially_returned','returned') and s.created_at >= now() - interval '30 days') + (select count(*) from ledger_transactions l where l.account_id = a.id and l.type = 'credit' and l.created_at >= now() - interval '30 days') >= 4`,
  high_frequency: sql`(select count(*) from sales s where s.account_id = a.id and s.status in ('completed','partially_returned','returned') and s.created_at >= now() - interval '30 days') + (select count(*) from ledger_transactions l where l.account_id = a.id and l.type = 'credit' and l.created_at >= now() - interval '30 days') >= 10`,
  inactive: sql`coalesce(a.last_activity_at, a.created_at) < now() - interval '60 days'`,
  outstanding_balance: sql`a.balance_minor > 0`,
  recently_repaid: sql`a.last_payment_at >= now() - interval '7 days'`,
};

export async function segmentMembers(db: Executor, ctx: MerchantContext, segment: Segment, opts: { limit?: number } = {}) {
  await requireFeature(db, ctx, "crm");
  await requirePermission(db, ctx, "customer.read");
  // Balance-based segments are financial: only roles that see totals.
  if ((segment === "outstanding_balance" || segment === "recently_repaid") && !can(ctx.role, "totals.read")) throw new AppError("FORBIDDEN", { permission: "totals.read" });
  if (!SEGMENTS.includes(segment)) throw new AppError("VALIDATION", { fields: { segment: "unknown" } });
  const rows = (await db.execute(sql`select a.id, a.display_name as name from customer_accounts a where a.shop_id = ${ctx.shop.id} and a.status <> 'closed' and ${SEGMENT_SQL[segment]} order by a.display_name limit ${Math.min(opts.limit ?? 100, 500)}`)) as unknown as { rows: { id: string; name: string }[] };
  return { segment, items: rows.rows };
}

export async function segmentsOf(db: Executor, shopId: string, accountId: string): Promise<Segment[]> {
  const checks = SEGMENTS.map((s) => sql`(${SEGMENT_SQL[s]}) as ${sql.identifier(s)}`);
  const r = (await db.execute(sql`select ${sql.join(checks, sql`, `)} from customer_accounts a where a.id = ${accountId} and a.shop_id = ${shopId}`)) as unknown as { rows: Record<Segment, boolean>[] };
  const row = r.rows[0];
  return row ? SEGMENTS.filter((s) => row[s]) : [];
}

// ---------------------------------------------------------------- customer 360 (§27)

/**
 * One customer, as this shop knows them, by section. Sections a role may not
 * see are absent (not empty): credit and payments need totals.read
 * (managers, owners); notes marked "managers" need customer.update. Viewing
 * is audited. Nothing from another shop is ever included.
 */
export async function customer360(db: Db, ctx: MerchantContext, accountId: string) {
  await requireFeature(db, ctx, "crm");
  await requirePermission(db, ctx, "customer.read");
  const a = await ownAccount(db, ctx, accountId);
  const financial = can(ctx.role, "totals.read");
  const [person] = await db.select({ phone: customers.phone, smsOptOut: customers.smsOptOut }).from(customers).where(eq(customers.id, a.customerId)).limit(1);
  const since = new Date(Date.now() - 365 * 86_400_000);
  const [purchases, tags, notes, comms, consent, segments] = await Promise.all([
    db.select({ id: sales.id, receiptNumber: sales.receiptNumber, status: sales.status, totalMinor: sales.totalMinor, createdAt: sales.createdAt }).from(sales).where(and(eq(sales.accountId, accountId), eq(sales.shopId, ctx.shop.id), gte(sales.createdAt, since))).orderBy(desc(sales.createdAt)).limit(20),
    listTags(db, ctx.shop.id, accountId),
    db
      .select({ id: customerNotes.id, category: customerNotes.category, body: customerNotes.body, visibility: customerNotes.visibility, createdBy: customerNotes.createdBy, createdAt: customerNotes.createdAt })
      .from(customerNotes)
      .where(and(eq(customerNotes.accountId, accountId), eq(customerNotes.shopId, ctx.shop.id), isNull(customerNotes.deletedAt), can(ctx.role, "customer.update") ? undefined : eq(customerNotes.visibility, "staff")))
      .orderBy(desc(customerNotes.createdAt))
      .limit(50),
    db.select({ template: notifications.template, channel: notifications.channel, status: notifications.status, createdAt: notifications.createdAt }).from(notifications).where(and(eq(notifications.shopId, ctx.shop.id), eq(notifications.accountId, accountId))).orderBy(desc(notifications.createdAt)).limit(20),
    db.select({ status: networkConsents.status, categories: networkConsents.categories, grantedAt: networkConsents.grantedAt, revokedAt: networkConsents.revokedAt }).from(networkConsents).where(and(eq(networkConsents.customerId, a.customerId), eq(networkConsents.recipientType, "shop"), eq(networkConsents.recipientId, ctx.shop.id))).orderBy(desc(networkConsents.grantedAt)).limit(1),
    segmentsOf(db, ctx.shop.id, accountId),
  ]);
  const credit = financial
    ? {
        balanceMinor: a.balanceMinor,
        creditLimitMinor: a.creditLimitMinor,
        lastPaymentAt: a.lastPaymentAt?.toISOString() ?? null,
        recent: await db.select({ id: ledgerTransactions.id, type: ledgerTransactions.type, amountMinor: ledgerTransactions.amountMinor, reference: ledgerTransactions.reference, createdAt: ledgerTransactions.createdAt }).from(ledgerTransactions).where(and(eq(ledgerTransactions.accountId, accountId), eq(ledgerTransactions.shopId, ctx.shop.id))).orderBy(desc(ledgerTransactions.createdAt)).limit(20),
      }
    : undefined;
  await writeAudit(db, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "commerce.customer_360_viewed", entityType: "customer_account", entityId: accountId, requestId: ctx.requestId, metadata: { financial } });
  return {
    profile: { id: a.id, name: a.displayName, phoneEnd: person?.phone.slice(-4) ?? null, status: a.status, since: a.createdAt.toISOString(), legacyNote: a.notes, tags, segments: financial ? segments : segments.filter((s) => s !== "outstanding_balance" && s !== "recently_repaid") },
    purchases: purchases.map((p) => ({ ...p, createdAt: p.createdAt.toISOString() })),
    ...(credit ? { credit } : {}),
    communication: { smsOptOut: person?.smsOptOut ?? false, recent: comms.map((c) => ({ ...c, createdAt: c.createdAt.toISOString() })) },
    interactions: notes.map((n) => ({ ...n, createdAt: n.createdAt.toISOString() })),
    consent: consent[0] ? { status: consent[0].status, categories: consent[0].categories, grantedAt: consent[0].grantedAt?.toISOString() ?? null, revokedAt: consent[0].revokedAt?.toISOString() ?? null } : null,
  };
}
