import { timingSafeEqual } from "node:crypto";
import { getDb } from "@/server/db/client";
import { runNamedJob } from "@/server/jobs";

/**
 * Intelligence scheduler (every 15 minutes in production): anomaly
 * detection, automated reminders for opted-in shops (policy-checked), and
 * AI usage retention. Each step is independent: one failing never stops the
 * others, and none of them touches the ledger. Disabled (404) unless
 * KREDI_CRON_SECRET is set; requires `Authorization: Bearer <secret>`.
 */
export async function POST(req: Request) {
  const secret = process.env.KREDI_CRON_SECRET;
  if (!secret) return new Response(null, { status: 404 });
  const given = Buffer.from(req.headers.get("authorization")?.replace(/^Bearer /, "") ?? "");
  const want = Buffer.from(secret);
  if (given.length !== want.length || !timingSafeEqual(given, want)) return Response.json({ error: { code: "FORBIDDEN" } }, { status: 403 });
  const db = await getDb();
  const out = await runNamedJob(db, "intelligence");
  return Response.json({ data: out }, { status: out.status === "failed" ? 500 : 200, headers: { "Cache-Control": "no-store" } });
}
