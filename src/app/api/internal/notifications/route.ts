import { timingSafeEqual } from "node:crypto";
import { getDb } from "@/server/db/client";
import { processNotifications } from "@/server/domain/notifications";
import { expireStalePayments } from "@/server/domain/payments";

/**
 * Scheduler entry point (cron every minute in production): expires stale
 * payment sessions (after checking the provider), dispatches pending domain
 * events and retries due messages. Disabled (404) unless
 * KREDI_CRON_SECRET is set; requires `Authorization: Bearer <secret>`.
 */
export async function POST(req: Request) {
  const secret = process.env.KREDI_CRON_SECRET;
  if (!secret) return new Response(null, { status: 404 });
  const given = Buffer.from(req.headers.get("authorization")?.replace(/^Bearer /, "") ?? "");
  const want = Buffer.from(secret);
  if (given.length !== want.length || !timingSafeEqual(given, want)) return Response.json({ error: { code: "FORBIDDEN" } }, { status: 403 });
  const db = await getDb();
  // Payments first: expiring or confirming them emits events the notification step then sends.
  const payments = await expireStalePayments(db);
  const result = { payments, ...(await processNotifications(db)) };
  return Response.json({ data: result }, { headers: { "Cache-Control": "no-store" } });
}
