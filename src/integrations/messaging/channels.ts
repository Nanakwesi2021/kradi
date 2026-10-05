import "server-only";
import type { Executor } from "@/server/db/client";
import { getSmsProvider } from "@/integrations/sms/provider";

/**
 * Notification channel adapters (Phase 5 §26–27, §36–39).
 *
 *   notification service ──▶ ChannelAdapter ──▶ provider
 *
 * Only configured channels are returned. Today that is SMS through the
 * development outbox (refused in production). WhatsApp, email and push are
 * NOT CONFIGURED: the architecture, preferences and storage exist, but no
 * adapter is returned, so nothing pretends to send on those channels and the
 * customer UI does not offer them. See docs/messaging-providers.md for what
 * each real integration requires before an adapter can be added.
 */
export type Channel = "sms" | "whatsapp" | "email" | "push";
export const CHANNELS: readonly Channel[] = ["sms", "whatsapp", "email", "push"];

export interface OutgoingMessage {
  to: string;
  body: string;
  subject?: string;
  /** Stable per notification attempt; passed to providers that support idempotent sends. */
  idempotencyKey: string;
}

export interface ChannelAdapter {
  readonly channel: Channel;
  readonly provider: string;
  send(db: Executor, msg: OutgoingMessage): Promise<{ providerReference: string | null }>;
}

class SmsAdapter implements ChannelAdapter {
  readonly channel = "sms" as const;
  constructor(private readonly sms: NonNullable<ReturnType<typeof getSmsProvider>>) {}
  get provider() {
    return this.sms.name;
  }
  send(db: Executor, msg: OutgoingMessage) {
    return this.sms.send(db, msg.to, msg.body);
  }
}

/** Tests can install adapters (e.g. a failing SMS provider) without touching configuration. */
let overrides: Partial<Record<Channel, ChannelAdapter | null>> | null = null;
export function setChannelOverridesForTests(o: typeof overrides) {
  overrides = o;
}

export function channelAdapter(channel: Channel): ChannelAdapter | null {
  if (overrides && channel in overrides) return overrides[channel] ?? null;
  switch (channel) {
    case "sms": {
      const sms = getSmsProvider();
      return sms ? new SmsAdapter(sms) : null;
    }
    case "whatsapp": // NOT CONFIGURED: needs a WhatsApp Business Platform account, approved templates (docs/messaging-providers.md)
    case "email": // NOT CONFIGURED: no transactional email provider selected
    case "push": // NOT CONFIGURED: no push service keys (VAPID / FCM / APNs)
      return null;
  }
}

export function configuredChannels(): Channel[] {
  return CHANNELS.filter((c) => channelAdapter(c) !== null);
}
