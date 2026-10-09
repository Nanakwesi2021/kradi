import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { getDb } from "@/server/db/client";
import { recordDeliveryReceipt } from "@/server/domain/notifications";
import { getSmsProvider } from "@/integrations/sms/provider";
import { log } from "@/server/log";

const standardReceiptSchema = z
  .object({
    providerReference: z.string().min(1).max(200),
    status: z.enum(["delivered", "failed"]),
  })
  .strict();

/**
 * Universal SMS Delivery Receipts Endpoint (Phase 24 §10).
 *
 * Authenticates delivery reports from:
 * 1. Concrete SMS Provider (Infobip, Twilio) via provider signature verification.
 * 2. KREDI standard signature (X-Kredi-Signature = hex(HMAC-SHA256(secret, raw body))).
 *
 * Updates message state to "delivered" or "failed" idempotently.
 */
export async function POST(req: Request) {
  const secret = process.env.SMS_WEBHOOK_SECRET;
  const provider = getSmsProvider();

  // If neither a webhook secret nor an active provider is configured, return 404 (not enabled).
  if (!secret && !provider) {
    return new Response(null, { status: 404 });
  }

  const raw = await req.text();
  let authenticated = false;

  // 1. Check provider-specific cryptographic signature if provider adapter supports it
  if (provider?.verifyWebhookSignature) {
    try {
      authenticated = await provider.verifyWebhookSignature({
        rawBody: raw,
        headers: req.headers,
        url: req.url,
      });
    } catch (e) {
      log.warn("sms.webhook.provider_verify_error", { provider: provider.name, error: e });
    }
  }

  // 2. Check standard X-Kredi-Signature fallback if configured and not yet authenticated
  if (!authenticated && secret) {
    const rawSig = req.headers.get("x-kredi-signature");
    if (rawSig) {
      try {
        const sig = Buffer.from(rawSig, "hex");
        const want = createHmac("sha256", secret).update(raw).digest();
        if (sig.length === want.length && timingSafeEqual(sig, want)) {
          authenticated = true;
        }
      } catch {
        authenticated = false;
      }
    }
  }

  if (!authenticated) {
    return Response.json({ error: { code: "FORBIDDEN" } }, { status: 403 });
  }

  // 3. Parse receipt payload (provider parser or standard schema)
  let providerReference: string | null = null;
  let status: "delivered" | "failed" | null = null;

  if (provider?.parseDeliveryReceipt) {
    const parsed = provider.parseDeliveryReceipt(raw);
    if (parsed) {
      providerReference = parsed.providerReference;
      status = parsed.status;
    }
  }

  if (!providerReference || !status) {
    try {
      const json = JSON.parse(raw);
      const parsed = standardReceiptSchema.safeParse(json);
      if (parsed.success) {
        providerReference = parsed.data.providerReference;
        status = parsed.data.status;
      }
    } catch {
      return Response.json({ error: { code: "VALIDATION" } }, { status: 422 });
    }
  }

  if (!providerReference || !status) {
    return Response.json({ error: { code: "VALIDATION" } }, { status: 422 });
  }

  // 4. Record delivery receipt idempotently in the database
  const db = await getDb();
  const result = await recordDeliveryReceipt(db, providerReference, status);

  return Response.json({ data: result });
}
