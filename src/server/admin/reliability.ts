import "server-only";
import { desc, eq } from "drizzle-orm";
import type { Db } from "../db/client";
import { webhookDeliveries, webhooks } from "../db/schema";
import type { Actor } from "../auth/context";
import { requireAdminPermission } from "./core";
import { AppError } from "../errors";
import { writeAudit } from "../domain/audit";
import { deliveryStats, replayDelivery, retryDelivery } from "../webhooks/engine";
import { integritySummary } from "../integrity/checks";
import { jobHealth } from "../jobs/runner";
import { breakerStates } from "../resilience/breaker";
import { routeStats, requestStats } from "../metrics";

/** Operator view of Phase 16 reliability signals. Read-only; no tenant content beyond ids. */
export async function reliabilityOverview(db: Db, actor: Actor) {
  requireAdminPermission(actor, "health.view");
  const [webhookStats, integrity, jobs] = await Promise.all([deliveryStats(db), integritySummary(db), jobHealth(db)]);
  return { api: requestStats(), routes: routeStats(), webhooks: webhookStats, integrity, jobs, circuits: breakerStates() };
}

/** Dead-letter queue of outbound webhooks across the platform (latest 100). URL host only. */
export async function deadLetters(db: Db, actor: Actor) {
  requireAdminPermission(actor, "notification.view");
  const rows = await db
    .select({ id: webhookDeliveries.id, shopId: webhookDeliveries.shopId, eventId: webhookDeliveries.eventId, eventType: webhookDeliveries.eventType, attempts: webhookDeliveries.attempts, responseStatus: webhookDeliveries.responseStatus, lastError: webhookDeliveries.lastError, updatedAt: webhookDeliveries.updatedAt, url: webhooks.url })
    .from(webhookDeliveries)
    .innerJoin(webhooks, eq(webhooks.id, webhookDeliveries.webhookId))
    .where(eq(webhookDeliveries.status, "dead"))
    .orderBy(desc(webhookDeliveries.updatedAt))
    .limit(100);
  return rows.map(({ url, ...r }) => ({ ...r, host: new URL(url).host }));
}

export async function adminRetryDelivery(db: Db, actor: Actor, id: string, mode: "retry" | "replay") {
  requireAdminPermission(actor, "notification.retry");
  const out = mode === "retry" ? ((await retryDelivery(db, id, {})) ? id : null) : await replayDelivery(db, id, {});
  if (!out) throw new AppError("NOT_FOUND");
  await writeAudit(db, { shopId: null, actorUserId: actor.userId, action: "admin.webhook_delivery_retried", entityType: "webhook_delivery", entityId: id, requestId: actor.requestId, metadata: { mode, deliveryId: out } });
  return { id: out, mode };
}
