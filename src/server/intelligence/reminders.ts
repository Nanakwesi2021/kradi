import "server-only";
import { and, eq, gt, sql, desc } from "drizzle-orm";
import type { Db, Executor } from "../db/client";
import { customerAccounts, customers, notifications, reminderPolicies, shops } from "../db/schema";
import { AppError } from "../errors";
import { enqueueNotification } from "../domain/notifications";
import { writeAudit } from "../domain/audit";
import { isEnabled } from "../admin/flags";
import { log } from "../log";

/**
 * Reminder policy engine (Phase 12 §8–§10, §52).
 *
 * The ONLY place that decides whether a payment reminder may be queued. Used by
 * the merchant's manual "Send reminder" (queueReminder) and by automation.
 * Deterministic: same inputs → same decision. No model is consulted here; a
 * model may at most suggest timing/wording elsewhere, and this policy still has
 * the final word.
 *
 * History is read from `notifications` (template = 'reminder'), the same table
 * the sender uses, so there is no second counter that can drift.
 */

export const POLICY_VERSION = "reminder-policy/1";

export interface ReminderPolicy {
  automationEnabled: boolean;
  cooldownHours: number;
  maxPer30Days: number;
  quietStartHour: number;
  quietEndHour: number;
  minDaysSinceLastPayment: number;
}

export const DEFAULT_POLICY: ReminderPolicy = {
  automationEnabled: false,
  cooldownHours: 72,
  maxPer30Days: 3,
  quietStartHour: 21,
  quietEndHour: 9,
  minDaysSinceLastPayment: 7,
};

/** Hard ceilings no shop setting can exceed (also a DB check). */
export const LIMITS = { minCooldownHours: 24, maxPer30Days: 6 } as const;

export type BlockReason =
  | "nothing_owed"
  | "account_not_active"
  | "shop_messages_off"
  | "customer_opted_out"
  | "cooldown"
  | "max_reached"
  | "quiet_hours"
  | "recent_payment"
  | "automation_off";

export interface ReminderDecision {
  allowed: boolean;
  reasons: BlockReason[];
  policyVersion: string;
  facts: {
    balanceMinor: number;
    lastReminderAt: string | null;
    remindersLast30Days: number;
    daysSinceLastPayment: number | null;
    localHour: number;
  };
}

export async function getReminderPolicy(db: Executor, shopId: string): Promise<ReminderPolicy> {
  const [row] = await db.select().from(reminderPolicies).where(eq(reminderPolicies.shopId, shopId));
  if (!row) return { ...DEFAULT_POLICY };
  return {
    automationEnabled: row.automationEnabled,
    cooldownHours: Math.max(LIMITS.minCooldownHours, row.cooldownHours),
    maxPer30Days: Math.min(LIMITS.maxPer30Days, row.maxPer30Days),
    quietStartHour: row.quietStartHour,
    quietEndHour: row.quietEndHour,
    minDaysSinceLastPayment: row.minDaysSinceLastPayment,
  };
}

export function localHour(now: Date, timeZone: string): number {
  const h = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hourCycle: "h23", timeZone }).format(now);
  return Number(h) % 24;
}

export function inQuietHours(hour: number, start: number, end: number): boolean {
  if (start === end) return false;
  return start > end ? hour >= start || hour < end : hour >= start && hour < end;
}

/** Pure decision from facts. Exported for unit tests. */
export function decide(
  policy: ReminderPolicy,
  f: {
    balanceMinor: number;
    accountActive: boolean;
    shopNotify: boolean;
    optedOut: boolean;
    lastReminderAt: Date | null;
    remindersLast30Days: number;
    lastPaymentAt: Date | null;
    hour: number;
    now: Date;
    automated: boolean;
  },
): BlockReason[] {
  const r: BlockReason[] = [];
  if (f.balanceMinor <= 0) r.push("nothing_owed");
  if (!f.accountActive) r.push("account_not_active");
  if (!f.shopNotify) r.push("shop_messages_off");
  if (f.optedOut) r.push("customer_opted_out");
  if (f.lastReminderAt && f.now.getTime() - f.lastReminderAt.getTime() < policy.cooldownHours * 3_600_000) r.push("cooldown");
  if (f.remindersLast30Days >= policy.maxPer30Days) r.push("max_reached");
  if (inQuietHours(f.hour, policy.quietStartHour, policy.quietEndHour)) r.push("quiet_hours");
  if (f.automated) {
    if (!policy.automationEnabled) r.push("automation_off");
    if (f.lastPaymentAt && f.now.getTime() - f.lastPaymentAt.getTime() < policy.minDaysSinceLastPayment * 86_400_000) r.push("recent_payment");
  }
  return r;
}

export async function evaluateReminder(
  db: Executor,
  shopId: string,
  accountId: string,
  opts: { automated?: boolean; now?: Date } = {},
): Promise<ReminderDecision> {
  const now = opts.now ?? new Date();
  const [row] = await db
    .select({
      balanceMinor: customerAccounts.balanceMinor,
      status: customerAccounts.status,
      lastPaymentAt: customerAccounts.lastPaymentAt,
      optedOut: customers.smsOptOut,
      shopNotify: shops.notifyCustomers,
      timezone: shops.timezone,
    })
    .from(customerAccounts)
    .innerJoin(customers, eq(customers.id, customerAccounts.customerId))
    .innerJoin(shops, eq(shops.id, customerAccounts.shopId))
    .where(and(eq(customerAccounts.id, accountId), eq(customerAccounts.shopId, shopId)));
  // Tenant isolation: an account of another shop is simply not found.
  if (!row) throw new AppError("NOT_FOUND");

  const since = new Date(now.getTime() - 30 * 86_400_000);
  const [hist] = await db
    .select({ n: sql<number>`count(*)::int`, last: sql<string | null>`max(${notifications.createdAt})` })
    .from(notifications)
    .where(
      and(
        eq(notifications.shopId, shopId),
        eq(notifications.accountId, accountId),
        eq(notifications.template, "reminder"),
        gt(notifications.createdAt, since),
        sql`${notifications.status} <> 'skipped'`,
      ),
    );
  const policy = await getReminderPolicy(db, shopId);
  const hour = localHour(now, row.timezone);
  const lastReminderAt = hist?.last ? new Date(hist.last) : null;
  const reasons = decide(policy, {
    balanceMinor: row.balanceMinor,
    accountActive: row.status === "active",
    shopNotify: row.shopNotify,
    optedOut: row.optedOut,
    lastReminderAt,
    remindersLast30Days: hist?.n ?? 0,
    lastPaymentAt: row.lastPaymentAt,
    hour,
    now,
    automated: !!opts.automated,
  });
  return {
    allowed: reasons.length === 0,
    reasons,
    policyVersion: POLICY_VERSION,
    facts: {
      balanceMinor: row.balanceMinor,
      lastReminderAt: lastReminderAt?.toISOString() ?? null,
      remindersLast30Days: hist?.n ?? 0,
      daysSinceLastPayment: row.lastPaymentAt ? Math.floor((now.getTime() - row.lastPaymentAt.getTime()) / 86_400_000) : null,
      localHour: hour,
    },
  };
}

/**
 * Recommendations (§8): accounts with an outstanding balance that the policy
 * would currently allow. Factual reason text only — no scoring, no labels.
 */
export async function reminderRecommendations(db: Executor, shopId: string, opts: { limit?: number; now?: Date } = {}) {
  const now = opts.now ?? new Date();
  const policy = await getReminderPolicy(db, shopId);
  const candidates = await db
    .select({ id: customerAccounts.id, name: customerAccounts.displayName, balanceMinor: customerAccounts.balanceMinor, lastPaymentAt: customerAccounts.lastPaymentAt })
    .from(customerAccounts)
    .where(
      and(
        eq(customerAccounts.shopId, shopId),
        eq(customerAccounts.status, "active"),
        gt(customerAccounts.balanceMinor, 0),
        // Owing for a while: no payment (or no account activity at all) for the policy's minimum number of days.
        sql`coalesce(${customerAccounts.lastPaymentAt}, ${customerAccounts.createdAt}) <= ${new Date(now.getTime() - policy.minDaysSinceLastPayment * 86_400_000).toISOString()}::timestamptz`,
      ),
    )
    .orderBy(sql`${customerAccounts.lastPaymentAt} asc nulls first`, desc(customerAccounts.balanceMinor))
    .limit(50);
  const out: { accountId: string; name: string; balanceMinor: number; daysSinceLastPayment: number | null; reason: "outstanding_balance" }[] = [];
  for (const c of candidates) {
    const d = await evaluateReminder(db, shopId, c.id, { now });
    if (!d.allowed) continue;
    out.push({ accountId: c.id, name: c.name, balanceMinor: c.balanceMinor, daysSinceLastPayment: d.facts.daysSinceLastPayment, reason: "outstanding_balance" });
    if (out.length >= (opts.limit ?? 5)) break;
  }
  return out;
}

export async function updateReminderPolicy(db: Db, shopId: string, userId: string, input: Partial<ReminderPolicy>, requestId: string | null = null) {
  const cur = await getReminderPolicy(db, shopId);
  const next = { ...cur, ...input };
  const hourOk = (h: number) => Number.isInteger(h) && h >= 0 && h <= 23;
  if (
    !Number.isInteger(next.cooldownHours) ||
    !Number.isInteger(next.maxPer30Days) ||
    next.cooldownHours < LIMITS.minCooldownHours ||
    next.cooldownHours > 24 * 30 ||
    next.maxPer30Days < 1 ||
    next.maxPer30Days > LIMITS.maxPer30Days ||
    !hourOk(next.quietStartHour) ||
    !hourOk(next.quietEndHour) ||
    !Number.isInteger(next.minDaysSinceLastPayment) ||
    next.minDaysSinceLastPayment < 0 ||
    next.minDaysSinceLastPayment > 90
  )
    throw new AppError("VALIDATION", { fields: { policy: "out_of_bounds" } });
  return db.transaction(async (tx) => {
    await tx
      .insert(reminderPolicies)
      .values({ shopId, ...next, updatedBy: userId, updatedAt: new Date() })
      .onConflictDoUpdate({ target: reminderPolicies.shopId, set: { ...next, updatedBy: userId, updatedAt: new Date() } });
    await writeAudit(tx, {
      shopId,
      actorUserId: userId,
      action: "intelligence.reminder_policy_updated",
      entityType: "reminder_policy",
      entityId: shopId,
      requestId,
      metadata: { before: cur, after: next },
    });
    return next;
  });
}

/** Most automated reminders one shop may queue in one scheduler run, whatever the candidate count. */
export const AUTOMATION_BATCH_PER_SHOP = 20;

/**
 * Automated reminders (§10). For every shop that opted in (policy) and has
 * the `automated_reminders` flag: candidates → eligibility → policy →
 * consent → queue → audit. Delivery, retries and receipts are the existing
 * notification worker's job. Re-running is safe: the cooldown, read from the
 * same notifications table, stops a second message to the same customer.
 */
export async function runAutomatedReminders(db: Db, opts: { now?: Date; shopId?: string } = {}) {
  const now = opts.now ?? new Date();
  const enabled = await db
    .select({ shopId: reminderPolicies.shopId, shopName: shops.name })
    .from(reminderPolicies)
    .innerJoin(shops, eq(shops.id, reminderPolicies.shopId))
    .where(and(eq(reminderPolicies.automationEnabled, true), eq(shops.status, "active"), opts.shopId ? eq(shops.id, opts.shopId) : undefined));
  const result = { shops: 0, evaluated: 0, queued: 0, blocked: {} as Partial<Record<BlockReason, number>> };
  for (const s of enabled) {
    if (!(await isEnabled(db, "automated_reminders", s.shopId))) continue;
    result.shops++;
    const candidates = await db
      .select({ id: customerAccounts.id, name: customerAccounts.displayName, phone: customers.phone, preferredLocale: customers.preferredLocale })
      .from(customerAccounts)
      .innerJoin(customers, eq(customers.id, customerAccounts.customerId))
      .where(and(eq(customerAccounts.shopId, s.shopId), eq(customerAccounts.status, "active"), gt(customerAccounts.balanceMinor, 0)))
      .orderBy(sql`${customerAccounts.lastPaymentAt} asc nulls first`)
      .limit(200);
    let queuedHere = 0;
    for (const c of candidates) {
      if (queuedHere >= AUTOMATION_BATCH_PER_SHOP) break;
      result.evaluated++;
      try {
        await db.transaction(async (tx) => {
          // Serialise per account so two concurrent runs cannot both pass the cooldown.
          await tx.execute(sql`select 1 from ${customerAccounts} where ${customerAccounts.id} = ${c.id} for update`);
          const d = await evaluateReminder(tx, s.shopId, c.id, { automated: true, now });
          if (!d.allowed) {
            for (const r of d.reasons) result.blocked[r] = (result.blocked[r] ?? 0) + 1;
            return;
          }
          const id = await enqueueNotification(tx, {
            shopId: s.shopId,
            recipientPhone: c.phone,
            template: "reminder",
            locale: c.preferredLocale ?? undefined,
            accountId: c.id,
            payload: { shop: s.shopName, balanceMinor: d.facts.balanceMinor, accountName: c.name, automated: true, policyVersion: POLICY_VERSION },
          });
          await writeAudit(tx, {
            shopId: s.shopId,
            actorUserId: null,
            action: "intelligence.automated_reminder_queued",
            entityType: "customer_account",
            entityId: c.id,
            requestId: null,
            metadata: { notificationId: id, policyVersion: POLICY_VERSION, facts: d.facts },
          });
          queuedHere++;
          result.queued++;
        });
      } catch (e) {
        // One account failing never stops the run, and never touches money.
        log.error("reminders.automation", { shopId: s.shopId, accountId: c.id, error: e });
      }
    }
  }
  return result;
}
