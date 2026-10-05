import "server-only";
import { after } from "next/server";
import type { Db } from "./db/client";
import { processNotifications } from "./domain/notifications";
import { processWebhookDeliveries } from "./webhooks/engine";
import { log } from "./log";

/**
 * Runs notification dispatch + delivery after the response has been sent
 * (Next.js `after`), so a slow or failing SMS provider can never delay or
 * fail the money operation. Outside a request (tests, scripts) this is a
 * no-op: callers there run processNotifications explicitly. A scheduler
 * calling POST /api/internal/notifications covers retries and restarts.
 */
export function scheduleNotificationWork(db: Db): void {
  if (process.env.KREDI_NOTIFICATIONS === "off") return;
  try {
    after(async () => {
      // Independent steps: a failing notification provider never stops webhooks, and vice versa.
      await processNotifications(db).catch((error: unknown) => log.error("background.notifications_failed", { error }));
      await processWebhookDeliveries(db, { limit: 20 }).catch((error: unknown) => log.error("background.webhooks_failed", { error }));
    });
  } catch {
    // Not inside a request scope.
  }
}
