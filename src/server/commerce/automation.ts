import "server-only";
import { and, asc, desc, eq, gt, gte, inArray, or, sql } from "drizzle-orm";
import type { Db, Executor } from "../db/client";
import { automationCursors, automationRuns, automations, commerceTasks, domainEvents, shops, type AutomationAction, type AutomationStatus, type AutomationTrigger } from "../db/schema";
import { AppError } from "../errors";
import { requireActiveShop, requirePermission, type MerchantContext } from "../auth/context";
import { writeAudit } from "../domain/audit";
import { emit } from "../domain/events";
import { log } from "../log";
import { commerceState, requireFeature } from "./config";

/**
 * Commerce automation (Phase 20 §55–§57, §88, §94). A closed catalogue:
 *
 *   triggers  low_stock, sale_completed, purchase_received, new_customer,
 *             payment_completed, large_outstanding_balance, customer_inactive
 *   actions   create_task, request_approval, recommend_reorder, notify_team
 *
 * Every action writes ONE row in `commerce_tasks` (a task, an approval
 * request, a recommendation or an in-app alert for the team) and nothing
 * else: no action spends money, orders stock, changes a price, a limit, a
 * balance or a record, or sends a message to a customer. A person acts on
 * the task through the normal, authorized screens (§94).
 *
 * Loop protection (§57), although no action emits an event today:
 * - dedupe: one run per (automation, event) — unique key;
 * - correlation: an event whose correlation id marks it as produced inside an
 *   automation run is skipped (loop);
 * - depth: events carry `automationDepth`; ≥ MAX_DEPTH is skipped;
 * - rate limit: `max_runs_per_hour` per automation;
 * - failure: 5 consecutive failures move the automation to FAILED.
 */
export const TRIGGER_EVENT: Record<Exclude<AutomationTrigger, "customer_inactive">, string> = {
  low_stock: "LowStockDetected",
  sale_completed: "SaleCompleted",
  purchase_received: "PurchaseReceived",
  new_customer: "CustomerCreated",
  payment_completed: "PaymentPosted",
  large_outstanding_balance: "BalanceUpdated",
};
export const TRIGGERS = ["low_stock", "sale_completed", "purchase_received", "new_customer", "payment_completed", "large_outstanding_balance", "customer_inactive"] as const;
export const ACTIONS = ["create_task", "request_approval", "recommend_reorder", "notify_team"] as const;
export const MAX_DEPTH = 3;
const MAX_ATTEMPTS = 3;
const FAILURES_TO_FAIL = 5;

export interface AutomationInput {
  name: string;
  trigger: AutomationTrigger;
  action: AutomationAction;
  conditions?: { minTotalMinor?: number; minBalanceMinor?: number; productIds?: string[]; inactiveDays?: number };
  actionConfig?: { title?: string };
  maxRunsPerHour?: number;
}

function validate(input: AutomationInput) {
  if (!TRIGGERS.includes(input.trigger)) throw new AppError("VALIDATION", { fields: { trigger: "unknown" } });
  if (!ACTIONS.includes(input.action)) throw new AppError("VALIDATION", { fields: { action: "unknown" } });
  if (input.action === "recommend_reorder" && input.trigger !== "low_stock") throw new AppError("VALIDATION", { fields: { action: "reorder_needs_low_stock" } });
  if (input.trigger === "large_outstanding_balance" && !(Number.isSafeInteger(input.conditions?.minBalanceMinor) && input.conditions!.minBalanceMinor! > 0)) throw new AppError("VALIDATION", { fields: { minBalanceMinor: "required" } });
  const name = input.name.trim();
  if (!name || name.length > 80) throw new AppError("VALIDATION", { fields: { name: "1_80" } });
  const title = input.actionConfig?.title?.trim();
  if (title && (title.length > 120 || /[<>{}]/.test(title))) throw new AppError("VALIDATION", { fields: { title: "invalid" } });
  return { name, title };
}

export async function createAutomation(db: Db, ctx: MerchantContext, input: AutomationInput) {
  requireActiveShop(ctx);
  await requireFeature(db, ctx, "automation");
  await requirePermission(db, ctx, "automation.manage");
  const { name, title } = validate(input);
  const [a] = await db
    .insert(automations)
    .values({ merchantId: ctx.shop.merchantId, shopId: ctx.shop.id, name, trigger: input.trigger, conditions: input.conditions ?? {}, action: input.action, actionConfig: title ? { title } : {}, ownerUserId: ctx.userId, maxRunsPerHour: Math.min(Math.max(input.maxRunsPerHour ?? 20, 1), 200) })
    .returning();
  await writeAudit(db, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "commerce.automation_changed", entityType: "automation", entityId: a!.id, requestId: ctx.requestId, metadata: { created: true, trigger: a!.trigger, action: a!.action, conditions: a!.conditions } });
  return a!;
}

export async function setAutomationStatus(db: Db, ctx: MerchantContext, id: string, status: Exclude<AutomationStatus, "failed">) {
  await requireFeature(db, ctx, "automation");
  await requirePermission(db, ctx, "automation.manage");
  const [a] = await db.update(automations).set({ status, consecutiveFailures: status === "active" ? 0 : sql`${automations.consecutiveFailures}`, updatedAt: new Date() }).where(and(eq(automations.id, id), eq(automations.shopId, ctx.shop.id))).returning();
  if (!a) throw new AppError("NOT_FOUND");
  await writeAudit(db, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "commerce.automation_changed", entityType: "automation", entityId: id, requestId: ctx.requestId, metadata: { status } });
  return a;
}

export async function listAutomations(db: Executor, ctx: MerchantContext) {
  await requireFeature(db, ctx, "automation");
  await requirePermission(db, ctx, "automation.manage");
  const list = await db.select().from(automations).where(eq(automations.shopId, ctx.shop.id)).orderBy(asc(automations.createdAt)).limit(100);
  const runs = list.length ? await db.select().from(automationRuns).where(inArray(automationRuns.automationId, list.map((a) => a.id))).orderBy(desc(automationRuns.createdAt)).limit(200) : [];
  return list.map((a) => ({ ...a, recentRuns: runs.filter((r) => r.automationId === a.id).slice(0, 10) }));
}

// ---------------------------------------------------------------- engine

interface TriggerEvent {
  key: string;
  shopId: string;
  trigger: AutomationTrigger;
  correlationId: string | null;
  depth: number;
  payload: Record<string, unknown>;
  relatedType?: string;
  relatedId?: string;
}

function conditionsMet(a: typeof automations.$inferSelect, e: TriggerEvent): boolean {
  const c = a.conditions as AutomationInput["conditions"] & Record<string, unknown>;
  if (c?.minTotalMinor && Number(e.payload.totalMinor ?? 0) < c.minTotalMinor) return false;
  if (c?.minBalanceMinor && Number(e.payload.balanceAfterMinor ?? 0) < c.minBalanceMinor) return false;
  if (Array.isArray(c?.productIds) && c.productIds.length && !c.productIds.includes(String(e.payload.productId ?? ""))) return false;
  return true;
}

const TASK_KIND: Record<AutomationAction, "task" | "approval_request" | "recommendation" | "alert"> = { create_task: "task", request_approval: "approval_request", recommend_reorder: "recommendation", notify_team: "alert" };

/** Executes one automation on one event. Writes exactly one run row (dedupe by key). */
async function runOne(db: Db, a: typeof automations.$inferSelect, e: TriggerEvent, attempt = 1) {
  const t0 = Date.now();
  const base = { automationId: a.id, shopId: e.shopId, trigger: e.trigger, eventKey: e.key, correlationId: e.correlationId, depth: e.depth, input: e.payload, attempt };
  const record = (status: "succeeded" | "skipped" | "failed", extra: { result?: Record<string, unknown>; error?: string } = {}) =>
    db.insert(automationRuns).values({ ...base, status, result: extra.result ?? null, error: extra.error ?? null, durationMs: Date.now() - t0 }).onConflictDoNothing().returning({ id: automationRuns.id });
  if (e.correlationId?.startsWith("automation:")) return record("skipped", { result: { reason: "loop" } });
  if (e.depth >= MAX_DEPTH) return record("skipped", { result: { reason: "max_depth" } });
  if (!conditionsMet(a, e)) return null; // not a run: the event does not concern this automation
  const [{ n } = { n: 0 }] = await db.select({ n: sql<number>`count(*)::int` }).from(automationRuns).where(and(eq(automationRuns.automationId, a.id), gte(automationRuns.createdAt, new Date(Date.now() - 3_600_000)), eq(automationRuns.status, "succeeded")));
  if (n >= a.maxRunsPerHour) return record("skipped", { result: { reason: "rate_limited", limit: a.maxRunsPerHour } });
  try {
    const title = (a.actionConfig as { title?: string }).title ?? `${a.trigger}`;
    const result = await db.transaction(async (tx) => {
      const [task] = await tx
        .insert(commerceTasks)
        .values({ shopId: e.shopId, kind: TASK_KIND[a.action], title, body: { automation: a.name, trigger: e.trigger, ...e.payload }, source: "automation", automationId: a.id, relatedType: e.relatedType ?? null, relatedId: e.relatedId ?? null, dedupeKey: `auto:${a.id}:${e.key}` })
        .onConflictDoNothing()
        .returning({ id: commerceTasks.id });
      const [run] = await tx.insert(automationRuns).values({ ...base, status: "succeeded", result: { taskId: task?.id ?? null, kind: TASK_KIND[a.action] }, durationMs: Date.now() - t0 }).onConflictDoNothing().returning({ id: automationRuns.id });
      if (run) await tx.update(automations).set({ consecutiveFailures: 0 }).where(eq(automations.id, a.id));
      return run;
    });
    return result ? [result] : [];
  } catch (error) {
    log.error("automation.run_failed", { automationId: a.id, error });
    const failures = a.consecutiveFailures + 1;
    await db.update(automations).set({ consecutiveFailures: failures, ...(failures >= FAILURES_TO_FAIL ? { status: "failed" as const } : {}), updatedAt: new Date() }).where(eq(automations.id, a.id));
    return record("failed", { error: error instanceof Error ? error.message.slice(0, 300) : "error" });
  }
}

async function automationsFor(db: Executor, shopId: string, trigger: AutomationTrigger) {
  return db.select().from(automations).where(and(eq(automations.shopId, shopId), eq(automations.trigger, trigger), eq(automations.status, "active")));
}

const EVENT_TO_TRIGGER = new Map(Object.entries(TRIGGER_EVENT).map(([t, ev]) => [ev, t as AutomationTrigger]));

/**
 * One pass over new outbox events (cursor), plus retries of failed runs.
 * Runs in the background job; never in a request. Returns counts.
 */
export async function runAutomations(db: Db, opts: { limit?: number } = {}) {
  const limit = opts.limit ?? 500;
  const [cur] = await db.select().from(automationCursors).where(eq(automationCursors.name, "main")).limit(1);
  const since = cur?.lastCreatedAt ?? new Date(Date.now() - 86_400_000);
  const events = await db
    .select()
    .from(domainEvents)
    .where(and(inArray(domainEvents.type, [...EVENT_TO_TRIGGER.keys()]), cur?.lastId ? or(gt(domainEvents.createdAt, since), and(eq(domainEvents.createdAt, since), gt(domainEvents.id, cur.lastId))) : gte(domainEvents.createdAt, since)))
    .orderBy(asc(domainEvents.createdAt), asc(domainEvents.id))
    .limit(limit);
  let runs = 0;
  const active = new Map<string, boolean>();
  for (const ev of events) {
    const trigger = EVENT_TO_TRIGGER.get(ev.type)!;
    const list = await automationsFor(db, ev.shopId, trigger);
    if (!list.length) continue;
    // The shop must still have automation usable (flag, plan, activation); otherwise nothing runs.
    if (!active.has(ev.shopId)) {
      const [s] = await db.select({ merchantId: shops.merchantId }).from(shops).where(eq(shops.id, ev.shopId)).limit(1);
      active.set(ev.shopId, Boolean(s) && (await commerceState(db, s!.merchantId, ev.shopId)).some((x) => x.feature === "automation" && x.usable));
    }
    if (!active.get(ev.shopId)) continue;
    const payload = ev.payload as Record<string, unknown>;
    const e: TriggerEvent = { key: `ev:${ev.id}`, shopId: ev.shopId, trigger, correlationId: ev.correlationId, depth: Number(payload.automationDepth ?? 0), payload: pick(payload), relatedType: ev.aggregateType, relatedId: ev.aggregateId };
    for (const a of list) if ((await runOne(db, a, e))?.length) runs += 1;
  }
  const last = events.at(-1);
  if (last) {
    await db
      .insert(automationCursors)
      .values({ name: "main", lastCreatedAt: last.createdAt, lastId: last.id })
      .onConflictDoUpdate({ target: automationCursors.name, set: { lastCreatedAt: last.createdAt, lastId: last.id, updatedAt: new Date() } });
  }
  const retried = await retryFailed(db);
  return { events: events.length, runs, retried };
}

/** Failed runs are retried (new attempt row) up to MAX_ATTEMPTS while the automation is still active. */
async function retryFailed(db: Db) {
  const failed = (await db.execute(sql`
    select r.automation_id, r.event_key, r.shop_id, r.trigger, r.correlation_id, r.depth, r.input, max(r.attempt) attempt
    from automation_runs r join automations a on a.id = r.automation_id
    where a.status = 'active' and r.created_at < now() - interval '5 minutes'
    group by 1, 2, 3, 4, 5, 6, 7
    having bool_and(r.status = 'failed') and max(r.attempt) < ${MAX_ATTEMPTS}
    limit 50`)) as unknown as { rows: { automation_id: string; event_key: string; shop_id: string; trigger: AutomationTrigger; correlation_id: string | null; depth: number; input: Record<string, unknown>; attempt: number }[] };
  let n = 0;
  for (const r of failed.rows) {
    const [a] = await db.select().from(automations).where(eq(automations.id, r.automation_id)).limit(1);
    if (!a) continue;
    await runOne(db, a, { key: r.event_key, shopId: r.shop_id, trigger: r.trigger, correlationId: r.correlation_id, depth: r.depth, payload: r.input }, r.attempt + 1);
    n += 1;
  }
  return n;
}

/** Only non-personal, non-free-text fields reach a task body. */
function pick(p: Record<string, unknown>) {
  const keep = ["saleId", "receipt", "totalMinor", "accountId", "balanceAfterMinor", "productId", "locationId", "availableMilli", "lowStockMilli", "poId", "receiptId", "complete", "reference", "amountMinor"];
  return Object.fromEntries(Object.entries(p).filter(([k]) => keep.includes(k)));
}

// ---------------------------------------------------------------- scheduled triggers

/**
 * Low stock scan: for tracked products at or below their threshold, one
 * `alert` task per product and day (inventory alerts, §47) and one
 * LowStockDetected event (automation trigger).
 */
export async function detectLowStock(db: Db) {
  const rows = (await db.execute(sql`
    select l.shop_id, sl.location_id, p.id product_id, p.name, sl.on_hand_milli - sl.reserved_milli available, p.low_stock_milli
    from stock_levels sl join products p on p.id = sl.product_id join stock_locations l on l.id = sl.location_id
    where p.track_stock and p.status = 'active' and p.low_stock_milli is not null and sl.on_hand_milli - sl.reserved_milli <= p.low_stock_milli and l.kind = 'shop'
    limit 2000`)) as unknown as { rows: { shop_id: string; location_id: string; product_id: string; name: string; available: string; low_stock_milli: string }[] };
  const day = new Date().toISOString().slice(0, 10);
  let created = 0;
  for (const r of rows.rows) {
    const inserted = await db.transaction(async (tx) => {
      const [task] = await tx
        .insert(commerceTasks)
        .values({ shopId: r.shop_id, kind: "alert", title: "low_stock", body: { productId: r.product_id, name: r.name, availableMilli: Number(r.available), lowStockMilli: Number(r.low_stock_milli) }, source: "system", relatedType: "product", relatedId: r.product_id, dedupeKey: `low_stock:${r.product_id}:${day}` })
        .onConflictDoNothing()
        .returning({ id: commerceTasks.id });
      if (task) await emit(tx, { shopId: r.shop_id, type: "LowStockDetected", aggregateType: "stock", aggregateId: r.product_id, payload: { productId: r.product_id, locationId: r.location_id, availableMilli: Number(r.available), lowStockMilli: Number(r.low_stock_milli) } });
      return Boolean(task);
    });
    if (inserted) created += 1;
  }
  return { checked: rows.rows.length, created };
}

/** Customers inactive for N days (default 60) at shops with an active customer_inactive automation. Monthly key per customer. */
export async function runInactiveCustomers(db: Db) {
  const list = await db.select().from(automations).where(and(eq(automations.trigger, "customer_inactive"), eq(automations.status, "active")));
  const month = new Date().toISOString().slice(0, 7);
  let runs = 0;
  for (const a of list) {
    const days = Math.min(Math.max(Number((a.conditions as { inactiveDays?: number }).inactiveDays ?? 60), 7), 365);
    const r = (await db.execute(sql`select id from customer_accounts where shop_id = ${a.shopId} and status = 'active' and coalesce(last_activity_at, created_at) < now() - make_interval(days => ${days}) order by id limit 200`)) as unknown as { rows: { id: string }[] };
    for (const acc of r.rows) if ((await runOne(db, a, { key: `inactive:${acc.id}:${month}`, shopId: a.shopId, trigger: "customer_inactive", correlationId: null, depth: 0, payload: { accountId: acc.id }, relatedType: "customer_account", relatedId: acc.id }))?.length) runs += 1;
  }
  return { automations: list.length, runs };
}

// ---------------------------------------------------------------- tasks

export async function listTasks(db: Executor, ctx: MerchantContext, q: { status?: "open" | "done" | "dismissed" }) {
  await requirePermission(db, ctx, "inventory.read");
  return db.select().from(commerceTasks).where(and(eq(commerceTasks.shopId, ctx.shop.id), eq(commerceTasks.status, q.status ?? "open"))).orderBy(desc(commerceTasks.createdAt)).limit(100);
}

/** Marking a task done or dismissed records who decided; it never executes anything. */
export async function resolveTask(db: Db, ctx: MerchantContext, id: string, status: "done" | "dismissed") {
  await requirePermission(db, ctx, "inventory.read");
  const [t] = await db.update(commerceTasks).set({ status, resolvedBy: ctx.userId, resolvedAt: new Date() }).where(and(eq(commerceTasks.id, id), eq(commerceTasks.shopId, ctx.shop.id), eq(commerceTasks.status, "open"))).returning();
  if (!t) throw new AppError("NOT_FOUND");
  await writeAudit(db, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "commerce.task_resolved", entityType: "commerce_task", entityId: id, requestId: ctx.requestId, metadata: { kind: t.kind, status } });
  return t;
}
