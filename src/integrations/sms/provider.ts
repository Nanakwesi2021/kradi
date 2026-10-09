import "server-only";
import type { Executor } from "@/server/db/client";
import { devOutbox } from "@/server/db/schema";
import { log } from "@/server/log";
import { calculateSmsSegments, isSmsKillSwitchActive } from "./controls";
import { InfobipSmsProvider } from "./infobip";
import { SandboxSmsProvider } from "./sandbox";
import { TwilioSmsProvider } from "./twilio";
import type {
  NormalizedDeliveryReceipt,
  SmsProvider,
  SmsProviderCapabilities,
  SmsSendRequest,
  SmsSendResult,
  WebhookVerificationInput,
} from "./types";

export * from "./types";
export * from "./controls";
export { InfobipSmsProvider } from "./infobip";
export { TwilioSmsProvider } from "./twilio";
export { SandboxSmsProvider } from "./sandbox";

/** Development only: writes messages to the dev_outbox table (read at /dev/outbox). */
export class DevOutboxProvider implements SmsProvider {
  readonly name = "dev-outbox";
  readonly senderId = "KREDI";

  getCapabilities(): SmsProviderCapabilities {
    return {
      supportsDeliveryReceipts: false,
      supportsAlphanumericSenderId: true,
      supportsIdempotency: false,
      maxConcatenatedSegments: 10,
    };
  }

  async send(
    db: Executor,
    to: string,
    body: string,
    _options?: Partial<SmsSendRequest>,
  ): Promise<SmsSendResult> {
    const { segments } = calculateSmsSegments(body);
    const [row] = await db
      .insert(devOutbox)
      .values({ recipientPhone: to, body })
      .returning({ id: devOutbox.id });

    return {
      providerReference: row?.id ?? null,
      status: "submitted",
      segments,
      costMinorMad: 0,
    };
  }
}

let testProviderOverride: SmsProvider | null | undefined = undefined;

/**
 * Installs a test provider override without mutating environment variables.
 * Pass `undefined` to reset to environment resolution.
 */
export function setSmsProviderForTests(provider: SmsProvider | null | undefined) {
  testProviderOverride = provider;
}

/**
 * Resolves the active SMS Provider based on environment configuration.
 *
 * Rules:
 * 1. Test override takes precedence if set.
 * 2. If emergency kill switch is active (`SMS_KILL_SWITCH=true` or `SMS_ENABLED=false`), returns null.
 * 3. In production (`NODE_ENV === "production"`), development sinks (`dev-outbox`, `sandbox`) are strictly refused.
 * 4. Missing credentials in production safely return null (callers surface SMS_UNAVAILABLE).
 */
export function getSmsProvider(): SmsProvider | null {
  if (testProviderOverride !== undefined) {
    return testProviderOverride;
  }

  if (isSmsKillSwitchActive()) {
    return null;
  }

  const kind = process.env.SMS_PROVIDER ?? (process.env.NODE_ENV === "production" ? "none" : "dev-outbox");
  const isProduction = process.env.NODE_ENV === "production";

  switch (kind) {
    case "dev-outbox": {
      if (isProduction) {
        log.warn("sms.provider.refused_in_production", { provider: "dev-outbox" });
        return null;
      }
      return new DevOutboxProvider();
    }

    case "sandbox": {
      if (isProduction) {
        log.warn("sms.provider.refused_in_production", { provider: "sandbox" });
        return null;
      }
      return new SandboxSmsProvider({ senderId: process.env.SMS_SENDER_ID ?? "KREDI" });
    }

    case "infobip": {
      const apiKey = process.env.INFOBIP_API_KEY ?? process.env.SMS_API_KEY;
      const baseUrl = process.env.INFOBIP_BASE_URL ?? process.env.SMS_BASE_URL;
      if (!apiKey || !baseUrl) {
        log.warn("sms.provider.missing_credentials", { provider: "infobip" });
        return null;
      }
      return new InfobipSmsProvider({
        apiKey,
        baseUrl,
        senderId: process.env.SMS_SENDER_ID ?? "KREDI",
        webhookSecret: process.env.SMS_WEBHOOK_SECRET,
      });
    }

    case "twilio": {
      const accountSid = process.env.TWILIO_ACCOUNT_SID ?? process.env.SMS_API_KEY;
      const authToken = process.env.TWILIO_AUTH_TOKEN ?? process.env.SMS_API_SECRET;
      if (!accountSid || !authToken) {
        log.warn("sms.provider.missing_credentials", { provider: "twilio" });
        return null;
      }
      return new TwilioSmsProvider({
        accountSid,
        authToken,
        from: process.env.SMS_SENDER_ID ?? "KREDI",
      });
    }

    case "none":
    default:
      return null;
  }
}
