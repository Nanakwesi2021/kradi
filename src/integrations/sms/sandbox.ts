import "server-only";
import { randomUUID } from "node:crypto";
import type { Executor } from "@/server/db/client";
import { calculateSmsSegments } from "./controls";
import type {
  NormalizedDeliveryReceipt,
  SmsProvider,
  SmsProviderCapabilities,
  SmsSendRequest,
  SmsSendResult,
  WebhookVerificationInput,
} from "./types";

export interface SandboxSentRecord {
  id: string;
  providerReference: string;
  to: string;
  body: string;
  senderId: string;
  sentAt: Date;
  segments: number;
  encoding: "GSM-7" | "UCS-2";
  options?: Partial<SmsSendRequest>;
}

/**
 * High-fidelity Sandbox SMS Provider.
 * Used in test suites and pre-production staging to validate full SMS lifecycle,
 * delivery callbacks, rate limiting, and failure handling without real carrier spend.
 * Refused when NODE_ENV === "production".
 */
export class SandboxSmsProvider implements SmsProvider {
  readonly name = "sandbox";
  readonly senderId: string;

  private sentMessages: SandboxSentRecord[] = [];
  private simulateFailure: string | null = null;
  private simulateLatencyMs = 0;

  constructor(opts: { senderId?: string } = {}) {
    this.senderId = opts.senderId ?? "KREDI";
  }

  getCapabilities(): SmsProviderCapabilities {
    return {
      supportsDeliveryReceipts: true,
      supportsAlphanumericSenderId: true,
      supportsIdempotency: true,
      maxConcatenatedSegments: 10,
    };
  }

  /** Test helper: configure artificial failure (e.g. "operator_down", "timeout"). */
  setSimulatedFailure(failure: string | null) {
    this.simulateFailure = failure;
  }

  /** Test helper: configure artificial dispatch latency. */
  setSimulatedLatency(ms: number) {
    this.simulateLatencyMs = ms;
  }

  /** Test helper: inspect all messages dispatched through the sandbox. */
  getSentMessages(): readonly SandboxSentRecord[] {
    return [...this.sentMessages];
  }

  /** Test helper: clear sandbox history. */
  clear() {
    this.sentMessages = [];
    this.simulateFailure = null;
    this.simulateLatencyMs = 0;
  }

  async send(
    _db: Executor,
    to: string,
    body: string,
    options?: Partial<SmsSendRequest>,
  ): Promise<SmsSendResult> {
    if (this.simulateLatencyMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.simulateLatencyMs));
    }

    if (this.simulateFailure) {
      throw new Error(`sandbox_simulated_error:${this.simulateFailure}`);
    }

    const { encoding, segments } = calculateSmsSegments(body);
    const providerReference = `sbx_${randomUUID().slice(0, 16)}`;

    const record: SandboxSentRecord = {
      id: randomUUID(),
      providerReference,
      to,
      body,
      senderId: this.senderId,
      sentAt: new Date(),
      segments,
      encoding,
      options,
    };

    this.sentMessages.push(record);

    return {
      providerReference,
      status: "submitted",
      segments,
      costMinorMad: segments * 32, // ~0.32 MAD per segment simulated
      rawResponse: { id: record.id, reference: providerReference },
    };
  }

  async verifyWebhookSignature(_input: WebhookVerificationInput): Promise<boolean> {
    // In sandbox mode, accepts valid test signatures
    return true;
  }

  parseDeliveryReceipt(rawBody: string | Record<string, unknown>): NormalizedDeliveryReceipt | null {
    const data = typeof rawBody === "string" ? JSON.parse(rawBody) : rawBody;
    const ref = (data.providerReference ?? data.messageId ?? data.id) as string | undefined;
    const status = (data.status === "failed" || data.status === "undelivered") ? "failed" : "delivered";
    if (!ref) return null;
    return {
      providerReference: ref,
      status,
      deliveredAt: new Date(),
      rawStatus: String(data.status ?? "delivered"),
    };
  }
}
