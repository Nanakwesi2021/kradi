import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { getDb } from "@/server/db/client";
import { recordDeliveryReceipt } from "@/server/domain/notifications";

const receipt = z.object({ providerReference: z.string().min(1).max(200), status: z.enum(["delivered", "failed"]) }).strict();

/**
 * Delivery receipts from the SMS provider: the only way a message becomes
 * "delivered". Disabled (404) unless SMS_WEBHOOK_SECRET is set. The body
 * must be signed: X-Kredi-Signature = hex(HMAC-SHA256(secret, raw body)).
 * The concrete provider's own signature scheme replaces this when one is chosen.
 */
export async function POST(req: Request) {
  const secret = process.env.SMS_WEBHOOK_SECRET;
  if (!secret) return new Response(null, { status: 404 });
  const raw = await req.text();
  const sig = Buffer.from(req.headers.get("x-kredi-signature") ?? "", "hex");
  const want = createHmac("sha256", secret).update(raw).digest();
  if (sig.length !== want.length || !timingSafeEqual(sig, want)) return Response.json({ error: { code: "FORBIDDEN" } }, { status: 403 });
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return Response.json({ error: { code: "VALIDATION" } }, { status: 422 });
  }
  const parsed = receipt.safeParse(body);
  if (!parsed.success) return Response.json({ error: { code: "VALIDATION" } }, { status: 422 });
  const result = await recordDeliveryReceipt(await getDb(), parsed.data.providerReference, parsed.data.status);
  return Response.json({ data: result });
}
