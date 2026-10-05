import { timingSafeEqual } from "node:crypto";
import { getDb } from "@/server/db/client";
import { runAnomalyDetection } from "@/server/intelligence/anomalies";
import { runAutomatedReminders } from "@/server/intelligence/reminders";
import { purgeAiUsage } from "@/server/intelligence/ai/usage";
import { log } from "@/server/log";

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
  const step = async <T>(name: string, fn: () => Promise<T>) => {
    const t = Date.now();
    try {
      return { ok: true, ms: Date.now() - t, result: await fn() };
    } catch (e) {
      log.error("intelligence.step_failed", { step: name, error: e });
      return { ok: false, ms: Date.now() - t };
    }
  };
  const data = {
    anomalies: await step("anomalies", () => runAnomalyDetection(db)),
    reminders: await step("reminders", () => runAutomatedReminders(db)),
    aiRetention: await step("ai_retention", () => purgeAiUsage(db)),
  };
  return Response.json({ data }, { headers: { "Cache-Control": "no-store" } });
}
