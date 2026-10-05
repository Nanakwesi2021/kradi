import "server-only";
import type { Executor } from "@/server/db/client";
import { devOutbox } from "@/server/db/schema";

/**
 * SMS/WhatsApp provider boundary. No production provider is integrated yet
 * (master spec open decision 2, Phase 4). Until then, `getSmsProvider`
 * returns null in production and callers must surface SMS_UNAVAILABLE rather
 * than pretend a message was sent.
 */
export interface SmsProvider {
  readonly name: string;
  send(db: Executor, to: string, body: string): Promise<{ providerReference: string | null }>;
}

/** Development only: writes messages to the dev_outbox table (read at /dev/outbox). */
class DevOutboxProvider implements SmsProvider {
  readonly name = "dev-outbox";
  async send(db: Executor, to: string, body: string) {
    const [row] = await db.insert(devOutbox).values({ recipientPhone: to, body }).returning({ id: devOutbox.id });
    return { providerReference: row?.id ?? null };
  }
}

export function getSmsProvider(): SmsProvider | null {
  const kind = process.env.SMS_PROVIDER ?? "dev-outbox";
  if (kind === "dev-outbox") {
    return process.env.NODE_ENV === "production" ? null : new DevOutboxProvider();
  }
  return null;
}
