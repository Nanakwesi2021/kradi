import "server-only";
import { randomInt } from "node:crypto";
import { and, asc, desc, eq, inArray, lt, or, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { Db, Executor } from "../db/client";
import { customerAccounts, ledgerTransactions, notifications, payments, platformAdmins, shops, supportCaseEvents, supportCases, syncOperations, users } from "../db/schema";
import { AppError } from "../errors";
import type { Actor } from "../auth/context";
import { adminAudit, authorizeAdmin, requireAdminPermission } from "./core";
import { adminCan } from "./rbac";
import { ADMIN_PAGE, decodeCursor, encodeCursor } from "./util";

/**
 * Support cases (Phase 7 §27–30). A case links to the records it is about;
 * its timeline is append-only. Statuses and priorities are closed lists.
 *
 * Priorities
 *   urgent  money is wrong or a merchant cannot work at all; first answer within 1 hour
 *   high    a merchant or customer is blocked on one workflow; within 4 hours
 *   normal  a question or a problem with a workaround; within 1 business day
 *   low     feedback, cosmetic issues; within 1 week
 */
export const CASE_STATUSES = ["open", "in_progress", "waiting_for_user", "waiting_for_provider", "resolved", "closed"] as const;
export const CASE_PRIORITIES = ["low", "normal", "high", "urgent"] as const;
export const CASE_CATEGORIES = ["account_access", "transaction_issue", "payment_issue", "notification_issue", "sync_issue", "dispute", "merchant_account", "other"] as const;
export type CaseStatus = (typeof CASE_STATUSES)[number];

/** Allowed moves; "closed" is final, "resolved" can be reopened. */
export const CASE_TRANSITIONS: Record<CaseStatus, CaseStatus[]> = {
  open: ["in_progress", "waiting_for_user", "waiting_for_provider", "resolved", "closed"],
  in_progress: ["waiting_for_user", "waiting_for_provider", "resolved", "closed"],
  waiting_for_user: ["in_progress", "resolved", "closed"],
  waiting_for_provider: ["in_progress", "resolved", "closed"],
  resolved: ["in_progress", "closed"],
  closed: [],
};

const text = (max: number) => z.string().trim().min(3).max(max).refine((v) => !/[<>\u0000-\u0008\u000b-\u001f]/.test(v), "text");
const uuid = z.string().uuid();
export const caseCreate = z
  .object({
    subject: text(140),
    category: z.enum(CASE_CATEGORIES),
    priority: z.enum(CASE_PRIORITIES).default("normal"),
    note: text(2000).optional(),
    merchantId: uuid.optional(),
    shopId: uuid.optional(),
    accountId: uuid.optional(),
    transactionId: uuid.optional(),
    paymentId: uuid.optional(),
    notificationId: uuid.optional(),
    syncOperationId: uuid.optional(),
  })
  .strict();
export const caseUpdate = z
  .object({
    status: z.enum(CASE_STATUSES).optional(),
    priority: z.enum(CASE_PRIORITIES).optional(),
    assignTo: uuid.nullable().optional(),
    note: text(2000).optional(),
    resolution: text(2000).optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, "empty");

const ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const ref = (prefix: string) => `${prefix}-${Array.from({ length: 6 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("")}`;

async function event(db: Executor, caseId: string, actorUserId: string, kind: string, e: { body?: string | null; from?: string | null; to?: string | null } = {}) {
  await db.insert(supportCaseEvents).values({ caseId, actorUserId, kind, body: e.body ?? null, fromValue: e.from ?? null, toValue: e.to ?? null });
}

/** Linked records must exist; the shop/merchant are derived from them when not given. */
async function resolveLinks(db: Executor, input: z.infer<typeof caseCreate>) {
  const links = { ...input };
  const one = async <T>(p: Promise<T[]>) => (await p)[0];
  if (links.transactionId) {
    const t = await one(db.select({ shopId: ledgerTransactions.shopId, accountId: ledgerTransactions.accountId }).from(ledgerTransactions).where(eq(ledgerTransactions.id, links.transactionId)));
    if (!t) throw new AppError("VALIDATION", { fields: { transactionId: "not_found" } });
    links.shopId ??= t.shopId;
    links.accountId ??= t.accountId;
  }
  if (links.paymentId) {
    const p = await one(db.select({ shopId: payments.shopId, accountId: payments.accountId }).from(payments).where(eq(payments.id, links.paymentId)));
    if (!p) throw new AppError("VALIDATION", { fields: { paymentId: "not_found" } });
    links.shopId ??= p.shopId;
    links.accountId ??= p.accountId;
  }
  if (links.notificationId && !(await one(db.select({ id: notifications.id }).from(notifications).where(eq(notifications.id, links.notificationId))))) throw new AppError("VALIDATION", { fields: { notificationId: "not_found" } });
  if (links.syncOperationId) {
    const s = await one(db.select({ shopId: syncOperations.shopId }).from(syncOperations).where(eq(syncOperations.id, links.syncOperationId)));
    if (!s) throw new AppError("VALIDATION", { fields: { syncOperationId: "not_found" } });
    links.shopId ??= s.shopId;
  }
  if (links.accountId) {
    const a = await one(db.select({ shopId: customerAccounts.shopId }).from(customerAccounts).where(eq(customerAccounts.id, links.accountId)));
    if (!a) throw new AppError("VALIDATION", { fields: { accountId: "not_found" } });
    links.shopId ??= a.shopId;
  }
  if (links.shopId) {
    const s = await one(db.select({ merchantId: shops.merchantId }).from(shops).where(eq(shops.id, links.shopId)));
    if (!s) throw new AppError("VALIDATION", { fields: { shopId: "not_found" } });
    links.merchantId ??= s.merchantId;
  }
  return links;
}

export async function createCase(db: Db, actor: Actor, input: z.infer<typeof caseCreate>) {
  const admin = await authorizeAdmin(db, actor, "support.manage", { entityType: "support_case" });
  const links = await resolveLinks(db, input);
  return db.transaction(async (tx) => {
    let created: { id: string; reference: string } | undefined;
    for (let i = 0; i < 5 && !created; i++) {
      const [row] = await tx
        .insert(supportCases)
        .values({
          reference: ref("CS"),
          subject: links.subject,
          category: links.category,
          priority: links.priority,
          merchantId: links.merchantId ?? null,
          shopId: links.shopId ?? null,
          accountId: links.accountId ?? null,
          transactionId: links.transactionId ?? null,
          paymentId: links.paymentId ?? null,
          notificationId: links.notificationId ?? null,
          syncOperationId: links.syncOperationId ?? null,
          createdBy: admin.userId,
        })
        .onConflictDoNothing({ target: supportCases.reference })
        .returning({ id: supportCases.id, reference: supportCases.reference });
      created = row;
    }
    if (!created) throw new AppError("INTERNAL");
    await event(tx, created.id, admin.userId, "created", { body: links.note ?? null, to: "open" });
    await adminAudit(tx, admin, { action: "support.case_created", permission: "support.manage", entityType: "support_case", entityId: created.id, shopId: links.shopId ?? null, merchantId: links.merchantId ?? null, metadata: { reference: created.reference, category: links.category, priority: links.priority } });
    return created;
  });
}

export async function updateCase(db: Db, actor: Actor, caseId: string, input: z.infer<typeof caseUpdate>) {
  const admin = await authorizeAdmin(db, actor, "support.manage", { entityType: "support_case", entityId: caseId });
  const [c] = await db.select().from(supportCases).where(eq(supportCases.id, caseId));
  if (!c) throw new AppError("NOT_FOUND");
  if (c.status === "closed") throw new AppError("CONFLICT", { reason: "closed" });
  const now = new Date();
  return db.transaction(async (tx) => {
    const patch: Partial<typeof supportCases.$inferInsert> = { updatedAt: now };
    if (input.assignTo !== undefined) {
      if (input.assignTo) {
        const [a] = await tx.select({ role: platformAdmins.role }).from(platformAdmins).where(and(eq(platformAdmins.userId, input.assignTo), eq(platformAdmins.status, "active")));
        // Only to someone who can actually work cases.
        if (!a || !adminCan(a.role, "support.manage")) throw new AppError("VALIDATION", { fields: { assignTo: "not_support" } });
      }
      patch.assignedTo = input.assignTo;
      await event(tx, c.id, admin.userId, "assigned", { from: c.assignedTo, to: input.assignTo });
    }
    if (input.priority && input.priority !== c.priority) {
      patch.priority = input.priority;
      await event(tx, c.id, admin.userId, "priority_changed", { from: c.priority, to: input.priority });
    }
    if (input.status && input.status !== c.status) {
      if (!CASE_TRANSITIONS[c.status].includes(input.status)) throw new AppError("CONFLICT", { reason: "transition", from: c.status, to: input.status });
      if (input.status === "resolved" && !input.resolution && !c.resolution) throw new AppError("VALIDATION", { fields: { resolution: "required" } });
      patch.status = input.status;
      if (input.status === "resolved") patch.resolvedAt = now;
      if (input.status === "closed") patch.closedAt = now;
      await event(tx, c.id, admin.userId, input.status === "resolved" ? "resolved" : "status_changed", { from: c.status, to: input.status, body: input.status === "resolved" ? (input.resolution ?? c.resolution) : null });
    }
    if (input.resolution) patch.resolution = input.resolution;
    if (input.note) await event(tx, c.id, admin.userId, "note", { body: input.note });
    await tx.update(supportCases).set(patch).where(eq(supportCases.id, c.id));
    await adminAudit(tx, admin, { action: "support.case_updated", permission: "support.manage", entityType: "support_case", entityId: c.id, shopId: c.shopId, merchantId: c.merchantId, metadata: { changes: Object.keys(input), status: patch.status ?? c.status } });
    return { id: c.id, status: patch.status ?? c.status };
  });
}

export async function listCases(db: Db, actor: Actor, q: { status?: string; priority?: string; assignedTo?: string; mine?: boolean; cursor?: string | null }) {
  requireAdminPermission(actor, "support.view");
  const conds: SQL[] = [];
  if (q.status === "active") conds.push(inArray(supportCases.status, ["open", "in_progress", "waiting_for_user", "waiting_for_provider"]));
  else if (q.status && (CASE_STATUSES as readonly string[]).includes(q.status)) conds.push(eq(supportCases.status, q.status as CaseStatus));
  if (q.priority && (CASE_PRIORITIES as readonly string[]).includes(q.priority)) conds.push(eq(supportCases.priority, q.priority as "low"));
  if (q.mine) conds.push(eq(supportCases.assignedTo, actor.userId));
  const cur = decodeCursor(q.cursor);
  if (cur) conds.push(or(lt(supportCases.updatedAt, new Date(cur.at)), and(eq(supportCases.updatedAt, new Date(cur.at)), lt(supportCases.id, cur.id)))!);
  const rows = await db
    .select({ id: supportCases.id, reference: supportCases.reference, subject: supportCases.subject, category: supportCases.category, priority: supportCases.priority, status: supportCases.status, assignedTo: supportCases.assignedTo, assigneeName: users.name, createdAt: supportCases.createdAt, updatedAt: supportCases.updatedAt })
    .from(supportCases)
    .leftJoin(users, eq(users.id, supportCases.assignedTo))
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(supportCases.updatedAt), desc(supportCases.id))
    .limit(ADMIN_PAGE + 1);
  const page = rows.slice(0, ADMIN_PAGE);
  return { items: page, next: rows.length > ADMIN_PAGE ? encodeCursor(page[page.length - 1]!.updatedAt, page[page.length - 1]!.id) : null };
}

export async function caseDetail(db: Db, actor: Actor, caseId: string) {
  requireAdminPermission(actor, "support.view");
  const [c] = await db.select().from(supportCases).where(eq(supportCases.id, caseId));
  if (!c) throw new AppError("NOT_FOUND");
  const timeline = await db
    .select({ id: supportCaseEvents.id, kind: supportCaseEvents.kind, body: supportCaseEvents.body, fromValue: supportCaseEvents.fromValue, toValue: supportCaseEvents.toValue, createdAt: supportCaseEvents.createdAt, actorName: users.name })
    .from(supportCaseEvents)
    .leftJoin(users, eq(users.id, supportCaseEvents.actorUserId))
    .where(eq(supportCaseEvents.caseId, caseId))
    .orderBy(asc(supportCaseEvents.createdAt));
  const assignees = await db
    .select({ userId: platformAdmins.userId, name: users.name, role: platformAdmins.role })
    .from(platformAdmins)
    .innerJoin(users, eq(users.id, platformAdmins.userId))
    .where(and(eq(platformAdmins.status, "active"), inArray(platformAdmins.role, ["platform_owner", "platform_admin", "support_admin"])));
  return { case: c, timeline, assignees, transitions: CASE_TRANSITIONS[c.status] };
}
