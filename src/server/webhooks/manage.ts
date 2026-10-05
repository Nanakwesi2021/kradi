import "server-only";
import { and, desc, eq, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { webhooks } from "../db/schema";
import type { MerchantContext } from "../auth/context";
import { requirePermission } from "../auth/context";
import { AppError } from "../errors";
import { encryptAtRest, randomToken } from "../secret";
import { writeAudit } from "../domain/audit";
import { listDeliveries, replayDelivery, retryDelivery, validateWebhookUrl, WEBHOOK_EVENT_TYPES } from "./engine";

/** Merchant management of outbound webhooks: owner only (integrations.manage), own shop only, audited. */
const MAX_WEBHOOKS_PER_SHOP = 5;

export async function listWebhooks(db: Db, ctx: MerchantContext) {
  await requirePermission(db, ctx, "integrations.manage");
  // The secret never leaves the server after creation.
  return db
    .select({ id: webhooks.id, url: webhooks.url, events: webhooks.events, status: webhooks.status, failureCount: webhooks.failureCount, createdAt: webhooks.createdAt })
    .from(webhooks)
    .where(eq(webhooks.shopId, ctx.shop.id))
    .orderBy(desc(webhooks.createdAt))
    .limit(MAX_WEBHOOKS_PER_SHOP * 4);
}

export async function createWebhook(db: Db, ctx: MerchantContext, input: { url: string; events: string[] }) {
  await requirePermission(db, ctx, "integrations.manage");
  const v = validateWebhookUrl(input.url);
  if (!v.ok) throw new AppError("VALIDATION", { fields: { url: v.reason } });
  const events = [...new Set(input.events)];
  if (events.some((e) => e !== "*" && !(WEBHOOK_EVENT_TYPES as readonly string[]).includes(e))) throw new AppError("VALIDATION", { fields: { events: "unknown_event" } });
  return db.transaction(async (tx) => {
    const [n] = await tx.select({ n: sql<number>`count(*)::int` }).from(webhooks).where(and(eq(webhooks.shopId, ctx.shop.id), sql`${webhooks.status} <> 'disabled'`));
    if ((n?.n ?? 0) >= MAX_WEBHOOKS_PER_SHOP) throw new AppError("VALIDATION", { fields: { url: "too_many_webhooks" } });
    const secret = `whsec_${randomToken(32)}`;
    const [row] = await tx
      .insert(webhooks)
      .values({ merchantId: ctx.shop.merchantId, shopId: ctx.shop.id, url: v.url.toString(), secretCiphertext: encryptAtRest(secret), events: events.length ? events : ["*"], createdBy: ctx.userId })
      .returning({ id: webhooks.id });
    await writeAudit(tx, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "integration.webhook_created", entityType: "webhook", entityId: row!.id, requestId: ctx.requestId, metadata: { host: v.url.host, events } });
    return { id: row!.id, secret };
  });
}

export async function setWebhookStatus(db: Db, ctx: MerchantContext, id: string, status: "active" | "disabled") {
  await requirePermission(db, ctx, "integrations.manage");
  const [row] = await db
    .update(webhooks)
    .set({ status, failureCount: status === "active" ? 0 : sql`${webhooks.failureCount}`, disabledAt: status === "disabled" ? new Date() : null })
    .where(and(eq(webhooks.id, id), eq(webhooks.shopId, ctx.shop.id)))
    .returning({ id: webhooks.id });
  if (!row) throw new AppError("NOT_FOUND");
  await writeAudit(db, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "integration.webhook_status_changed", entityType: "webhook", entityId: id, requestId: ctx.requestId, metadata: { status } });
  return { id, status };
}

export async function shopDeliveries(db: Db, ctx: MerchantContext, status?: "pending" | "delivered" | "dead") {
  await requirePermission(db, ctx, "integrations.manage");
  return listDeliveries(db, ctx.shop.id, { status, limit: 100 });
}

export async function merchantRetryDelivery(db: Db, ctx: MerchantContext, deliveryId: string, mode: "retry" | "replay") {
  await requirePermission(db, ctx, "integrations.manage");
  const id = mode === "retry" ? ((await retryDelivery(db, deliveryId, { shopId: ctx.shop.id })) ? deliveryId : null) : await replayDelivery(db, deliveryId, { shopId: ctx.shop.id });
  if (!id) throw new AppError("NOT_FOUND");
  await writeAudit(db, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "integration.webhook_delivery_retried", entityType: "webhook_delivery", entityId: deliveryId, requestId: ctx.requestId, metadata: { mode, deliveryId: id } });
  return { id, mode };
}
