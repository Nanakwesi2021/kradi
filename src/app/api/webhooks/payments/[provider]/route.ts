import { getDb } from "@/server/db/client";
import { providerByName } from "@/integrations/payments/provider";
import { handlePaymentWebhook } from "@/server/domain/payments";
import { scheduleNotificationWork } from "@/server/background";

/**
 * Payment provider webhooks (Phase 5 §16). No session, no CSRF check: the
 * provider signature is the authentication. The raw body is verified before
 * any parsing; duplicates answer 200 without effect; the provider is then
 * asked for the authoritative status. 404 for a provider that is not configured.
 */
export async function POST(req: Request, ctx: { params: Promise<{ provider: string }> }) {
  const provider = providerByName((await ctx.params).provider);
  if (!provider) return new Response(null, { status: 404 });
  const db = await getDb();
  const raw = await req.text();
  const r = await handlePaymentWebhook(db, provider, raw, req.headers);
  if (r.outcome === "accepted") scheduleNotificationWork(db);
  return Response.json({ received: r.outcome !== "rejected", outcome: r.outcome }, { status: r.status, headers: { "Cache-Control": "no-store" } });
}
