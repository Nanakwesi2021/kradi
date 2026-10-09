import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import type { Executor } from "@/server/db/client";
import { log } from "@/server/log";
import { calculateSmsSegments } from "./controls";
import type {
  NormalizedDeliveryReceipt,
  SmsProvider,
  SmsProviderCapabilities,
  SmsSendRequest,
  SmsSendResult,
  WebhookVerificationInput,
} from "./types";

export interface TwilioConfig {
  accountSid: string;
  authToken: string;
  from?: string;
  timeoutMs?: number;
}

/**
 * Twilio SMS Provider Adapter (Phase 24 §4).
 * Fallback SMS gateway for international failover.
 */
export class TwilioSmsProvider implements SmsProvider {
  readonly name = "twilio";
  readonly senderId: string;
  private readonly accountSid: string;
  private readonly authToken: string;
  private readonly timeoutMs: number;

  constructor(config: TwilioConfig) {
    if (!config.accountSid || !config.authToken) {
      throw new Error("TWILIO_CONFIG_MISSING: accountSid and authToken are required");
    }
    this.accountSid = config.accountSid;
    this.authToken = config.authToken;
    this.senderId = config.from ?? "KREDI";
    this.timeoutMs = config.timeoutMs ?? 10_000;
  }

  getCapabilities(): SmsProviderCapabilities {
    return {
      supportsDeliveryReceipts: true,
      supportsAlphanumericSenderId: true,
      supportsIdempotency: false, // Twilio Messages API does not natively support custom idempotency keys
      maxConcatenatedSegments: 10,
    };
  }

  async send(
    _db: Executor,
    to: string,
    body: string,
    _options?: Partial<SmsSendRequest>,
  ): Promise<SmsSendResult> {
    const endpoint = `https://api.twilio.com/2010-04-01/Accounts/${this.accountSid}/Messages.json`;
    const { segments } = calculateSmsSegments(body);

    const params = new URLSearchParams();
    params.set("To", to);
    params.set("From", this.senderId);
    params.set("Body", body);

    const authHeader = `Basic ${Buffer.from(`${this.accountSid}:${this.authToken}`).toString("base64")}`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          Authorization: authHeader,
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
        },
        body: params.toString(),
        signal: controller.signal,
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        log.error("twilio.send_failed", { status: res.status, body: errText.slice(0, 200) });
        throw new Error(`twilio_http_error:${res.status}`);
      }

      const json = (await res.json()) as {
        sid?: string;
        status?: string;
        num_segments?: string;
      };

      const sid = json.sid ?? null;
      const numSegments = json.num_segments ? parseInt(json.num_segments, 10) : segments;

      return {
        providerReference: sid,
        status: "submitted",
        segments: numSegments,
        costMinorMad: numSegments * 65, // ~0.65 MAD per segment
        rawResponse: json,
      };
    } catch (e) {
      if (e instanceof Error && e.name === "AbortError") {
        throw new Error("twilio_timeout");
      }
      throw e;
    } finally {
      clearTimeout(timeout);
    }
  }

  async verifyWebhookSignature(input: WebhookVerificationInput): Promise<boolean> {
    const headers = input.headers;
    const sigHeader =
      headers instanceof Headers ? headers.get("x-twilio-signature") : headers["x-twilio-signature"];

    if (!sigHeader) return false;
    const providedSig = Array.isArray(sigHeader) ? sigHeader[0] : sigHeader;
    if (!providedSig || !input.url) return false;

    try {
      // Twilio signature calculation: HMAC-SHA1(authToken, url + sorted POST params)
      const params = new URLSearchParams(input.rawBody);
      const keys = Array.from(params.keys()).sort();
      let dataToSign = input.url;
      for (const k of keys) {
        dataToSign += `${k}${params.get(k) ?? ""}`;
      }

      const expectedSig = createHmac("sha1", this.authToken).update(dataToSign).digest("base64");
      const a = Buffer.from(providedSig);
      const b = Buffer.from(expectedSig);
      return a.length === b.length && timingSafeEqual(a, b);
    } catch {
      return false;
    }
  }

  parseDeliveryReceipt(rawBody: string | Record<string, unknown>): NormalizedDeliveryReceipt | null {
    try {
      let params: Record<string, string> = {};
      if (typeof rawBody === "string") {
        if (rawBody.trim().startsWith("{")) {
          params = JSON.parse(rawBody);
        } else {
          const parsed = new URLSearchParams(rawBody);
          parsed.forEach((val, key) => {
            params[key] = val;
          });
        }
      } else {
        params = rawBody as Record<string, string>;
      }

      const sid = params.MessageSid ?? params.SmsSid ?? params.sid;
      if (!sid) return null;

      const status = (params.MessageStatus ?? params.SmsStatus ?? params.status ?? "").toLowerCase();
      const isDelivered = status === "delivered";
      const isFailed = status === "undelivered" || status === "failed";

      return {
        providerReference: sid,
        status: isDelivered ? "delivered" : isFailed ? "failed" : "delivered",
        deliveredAt: new Date(),
        rawStatus: status,
        failureReason: isFailed ? params.ErrorCode ?? "delivery_failed" : undefined,
      };
    } catch {
      return null;
    }
  }
}
