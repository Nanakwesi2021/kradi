import { z } from "zod";
import { getDb } from "@/server/db/client";
import { getPaymentProvider } from "@/integrations/payments/provider";
import { sandboxComplete } from "@/integrations/payments/sandbox";
import { handlePaymentWebhook } from "@/server/domain/payments";
import { scheduleNotificationWork } from "@/server/background";

const body = z.object({ outcome: z.enum(["succeeded", "failed", "cancelled"]) }).strict();

/**
 * SANDBOX ONLY (development): the test checkout page calls this when the
 * tester chooses an outcome. The sandbox updates its own state and its
 * signed webhook goes through exactly the same verification path as a real
 * provider's. 404 unless the sandbox provider is active and not in production.
 */
export async function POST(req: Request, ctx: { params: Promise<{ reference: string }> }) {
  const provider = getPaymentProvider();
  if (process.env.NODE_ENV === "production" || provider?.name !== "sandbox") return new Response(null, { status: 404 });
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: { code: "VALIDATION" } }, { status: 422 });
  const done = await sandboxComplete((await ctx.params).reference, parsed.data.outcome);
  if (!done) return new Response(null, { status: 404 });
  const db = await getDb();
  const headers = new Headers({ "x-sandbox-signature": done.signature });
  const r = await handlePaymentWebhook(db, provider, done.body, headers);
  scheduleNotificationWork(db);
  return Response.json({ data: { outcome: r.outcome, returnUrl: done.returnUrl } });
}
