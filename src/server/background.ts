import "server-only";
import { after } from "next/server";
import type { Db } from "./db/client";
import { processNotifications } from "./domain/notifications";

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
      await processNotifications(db);
    });
  } catch {
    // Not inside a request scope.
  }
}
