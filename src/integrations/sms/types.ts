import type { Executor } from "@/server/db/client";

/**
 * Provider-independent SMS and messaging types (Phase 24 §4).
 */

export type SmsDeliveryStatus = "submitted" | "delivered" | "failed" | "queued" | "expired";

export interface SmsSendRequest {
  to: string;
  body: string;
  subject?: string;
  idempotencyKey?: string;
  templateId?: string;
  correlationId?: string;
}

export interface SmsSendResult {
  providerReference: string | null;
  status?: SmsDeliveryStatus;
  segments?: number;
  costMinorMad?: number;
  rawResponse?: unknown;
}

export interface SmsProviderCapabilities {
  readonly supportsDeliveryReceipts: boolean;
  readonly supportsAlphanumericSenderId: boolean;
  readonly supportsIdempotency: boolean;
  readonly maxConcatenatedSegments: number;
}

export interface NormalizedDeliveryReceipt {
  providerReference: string;
  status: "delivered" | "failed";
  deliveredAt?: Date;
  failureReason?: string;
  rawStatus?: string;
}

export interface WebhookVerificationInput {
  rawBody: string;
  headers: Headers | Record<string, string | string[] | undefined>;
  url?: string;
}

/**
 * Universal SMS Gateway contract.
 * Preserves backwards compatibility with legacy send(db, to, body) signature
 * while supporting rich options and provider-independent lifecycle hooks.
 */
export interface SmsProvider {
  readonly name: string;
  readonly senderId?: string;

  /**
   * Primary dispatch method.
   * `options` carries idempotency keys and request metadata.
   */
  send(
    db: Executor,
    to: string,
    body: string,
    options?: Partial<SmsSendRequest>,
  ): Promise<SmsSendResult>;

  /** Exposes provider capabilities for queue tuning and segment estimation. */
  getCapabilities?(): SmsProviderCapabilities;

  /** Optional provider-specific webhook cryptographic signature verification. */
  verifyWebhookSignature?(input: WebhookVerificationInput): Promise<boolean>;

  /** Optional parser for provider-specific delivery receipt payloads. */
  parseDeliveryReceipt?(rawBody: string | Record<string, unknown>): NormalizedDeliveryReceipt | null;
}
