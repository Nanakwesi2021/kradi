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

export interface InfobipConfig {
  apiKey: string;
  baseUrl: string;
  senderId?: string;
  webhookSecret?: string;
  timeoutMs?: number;
}

/**
 * Infobip SMS Provider Adapter (Phase 24 §4).
 * Primary recommended SMS gateway for Moroccan carrier delivery (IAM, Orange, inwi).
 */
export class InfobipSmsProvider implements SmsProvider {
  readonly name = "infobip";
  readonly senderId: string;
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly webhookSecret?: string;
  private readonly timeoutMs: number;

  constructor(config: InfobipConfig) {
    if (!config.apiKey || !config.baseUrl) {
      throw new Error("INFOBIP_CONFIG_MISSING: apiKey and baseUrl are required");
    }
    this.apiKey = config.apiKey;
    this.baseUrl = config.baseUrl.replace(/\/+$/, "");
    this.senderId = config.senderId ?? "KREDI";
    this.webhookSecret = config.webhookSecret;
    this.timeoutMs = config.timeoutMs ?? 10_000;
  }

  getCapabilities(): SmsProviderCapabilities {
    return {
      supportsDeliveryReceipts: true,
      supportsAlphanumericSenderId: true,
      supportsIdempotency: true,
      maxConcatenatedSegments: 8,
    };
  }

  async send(
    _db: Executor,
    to: string,
    body: string,
    options?: Partial<SmsSendRequest>,
  ): Promise<SmsSendResult> {
    const endpoint = `${this.baseUrl}/sms/2/text/advanced`;
    const { segments } = calculateSmsSegments(body);

    const payload = {
      messages: [
        {
          destinations: [{ to }],
          from: this.senderId,
          text: body,
          ...(options?.idempotencyKey ? { callbackData: options.idempotencyKey } : {}),
        },
      ],
    };

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          Authorization: `App ${this.apiKey}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        log.error("infobip.send_failed", { status: res.status, body: errText.slice(0, 200) });
        throw new Error(`infobip_http_error:${res.status}`);
      }

      const json = (await res.json()) as {
        messages?: Array<{
          messageId?: string;
          status?: { groupName?: string; name?: string; id?: number };
          smsCount?: number;
        }>;
      };

      const firstMsg = json.messages?.[0];
      const messageId = firstMsg?.messageId ?? null;
      const smsCount = firstMsg?.smsCount ?? segments;

      return {
        providerReference: messageId,
        status: "submitted",
        segments: smsCount,
        costMinorMad: smsCount * 32, // ~0.32 MAD per segment
        rawResponse: json,
      };
    } catch (e) {
      if (e instanceof Error && e.name === "AbortError") {
        throw new Error("infobip_timeout");
      }
      throw e;
    } finally {
      clearTimeout(timeout);
    }
  }

  async verifyWebhookSignature(input: WebhookVerificationInput): Promise<boolean> {
    if (!this.webhookSecret) {
      // If no secret configured, reject for security
      return false;
    }

    const headers = input.headers;
    const sigHeader =
      headers instanceof Headers
        ? headers.get("x-callback-signature") ?? headers.get("x-kredi-signature")
        : (headers["x-callback-signature"] ?? headers["x-kredi-signature"]);

    if (!sigHeader) return false;

    const providedSig = Array.isArray(sigHeader) ? sigHeader[0] : sigHeader;
    if (!providedSig) return false;

    try {
      const expectedSig = createHmac("sha256", this.webhookSecret).update(input.rawBody).digest("hex");
      const a = Buffer.from(providedSig, "hex");
      const b = Buffer.from(expectedSig, "hex");
      return a.length === b.length && timingSafeEqual(a, b);
    } catch {
      return false;
    }
  }

  parseDeliveryReceipt(rawBody: string | Record<string, unknown>): NormalizedDeliveryReceipt | null {
    try {
      const data = typeof rawBody === "string" ? JSON.parse(rawBody) : rawBody;
      // Infobip DLR format: { results: [{ messageId, status: { groupName } }] }
      const result = Array.isArray(data.results) ? data.results[0] : data;
      if (!result?.messageId) return null;

      const groupName = result.status?.groupName?.toUpperCase?.() ?? "";
      const isDelivered = groupName === "DELIVERED";
      const isFailed = groupName === "UNDELIVERABLE" || groupName === "EXPIRED" || groupName === "REJECTED";

      return {
        providerReference: result.messageId,
        status: isDelivered ? "delivered" : isFailed ? "failed" : "delivered",
        deliveredAt: result.doneAt ? new Date(result.doneAt) : new Date(),
        rawStatus: result.status?.name ?? groupName,
        failureReason: isFailed ? result.error?.description ?? "undeliverable" : undefined,
      };
    } catch {
      return null;
    }
  }
}
