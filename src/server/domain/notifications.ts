import "server-only";
import { contactRevoked } from "../network/consent";
import { enqueueWebhooksForEvent } from "../webhooks/engine";
import { CircuitOpenError, withBreaker } from "../resilience/breaker";
import { withTimeout } from "../resilience/timeout";
import { and, asc, desc, eq, inArray, isNull, lt, lte, or, sql } from "drizzle-orm";
import { DEFAULT_LOCALE, type Locale } from "@/i18n/config";
import { formatMoney } from "@/lib/money";
import { formatWhen } from "@/lib/dates";
import type { SmsProvider } from "@/integrations/sms/provider";
import { channelAdapter, configuredChannels, type Channel, type ChannelAdapter } from "@/integrations/messaging/channels";
import { renderTemplate, TEMPLATE_VERSION, type TemplateId } from "@/notifications/templates";
import type { Db, Executor } from "../db/client";
import { customerAccounts, customers, domainEvents, notificationAttempts, notifications, shops, users } from "../db/schema";
import { log } from "../log";
import { writeAudit } from "./audit";
import { track } from "./analytics";

/**
 * Notification service (Phase 4 §31–33, Phase 5 §26–35).
 *
 *   ledger / payments / customers ──emit──▶ domain_events   (same DB transaction as the change)
 *   dispatchDomainEvents ─────────────────▶ notifications   (after commit; one per event, unique event_id)
 *   deliverQueuedNotifications ───────────▶ channel adapter (SMS today; WhatsApp/email/push NOT CONFIGURED)
 *   recordDeliveryReceipt ────────────────▶ delivered       (only on a signed provider receipt)
 *
 * State machine (docs/notifications.md):
 *   queued ──▶ processing ──▶ sent ──▶ delivered
 *                  │  ▲          └──▶ failed (provider-reported)
 *                  ▼  │
 *               retrying          (attempt failed, attempts < MAX_ATTEMPTS, backoff)
 *                  └──▶ failed    (attempts exhausted)
 *   queued | retrying | processing ──▶ skipped (opted out / channel not configured)
 *
 * The money transaction never waits for, and can never be rolled back by,
 * any step after the first arrow. The text is rendered at send time from the
 * stored payload, in the recipient's language (never the merchant's).
 */
export type NotificationTemplate =
  | "credit"
  | "payment"
  | "reversal"
  | "welcome"
  | "reminder"
  | "digital_payment_succeeded"
  | "digital_payment_failed";
export type NotificationStatus = "queued" | "processing" | "retrying" | "sent" | "delivered" | "failed" | "skipped";

export const MAX_ATTEMPTS = 5;
const PROVIDER_TIMEOUT_MS = 15_000;
/** Lease while a worker is sending, so a crashed worker's rows come back (at-least-once). */
const LEASE_MS = 5 * 60_000;
const backoffMs = (attempt: number) => Math.min(30_000 * 2 ** (attempt - 1), 30 * 60_000);

export const NOTIFICATION_TRANSITIONS: Record<NotificationStatus, readonly NotificationStatus[]> = {
  queued: ["processing", "skipped"],
  retrying: ["processing", "skipped"],
  processing: ["sent", "retrying", "failed", "skipped", "processing"],
  sent: ["delivered", "failed"],
  delivered: [],
  failed: [],
  skipped: [],
};
export function canTransitionNotification(from: NotificationStatus, to: NotificationStatus): boolean {
  return NOTIFICATION_TRANSITIONS[from].includes(to);
}

type Payload = Record<string, string | number | boolean | null>;

export async function enqueueNotification(
  db: Executor,
  n: {
    shopId: string;
    recipientPhone: string;
    template: NotificationTemplate;
    locale?: Locale;
    channel?: Channel;
    payload: Payload;
    eventId?: string;
    accountId?: string;
    transactionId?: string;
    status?: "queued" | "skipped";
    lastError?: string;
  },
): Promise<string | null> {
  const [row] = await db
    .insert(notifications)
    .values({
      shopId: n.shopId,
      recipientPhone: n.recipientPhone,
      template: n.template,
      templateVersion: TEMPLATE_VERSION,
      locale: n.locale ?? DEFAULT_LOCALE,
      channel: n.channel ?? "sms",
      payload: n.payload,
      eventId: n.eventId ?? null,
      accountId: n.accountId ?? null,
      transactionId: n.transactionId ?? null,
      status: n.status ?? "queued",
      lastError: n.lastError ?? null,
    })
    .onConflictDoNothing({ target: notifications.eventId })
    .returning({ id: notifications.id });
  if (row) log.info("notification.queued", { notificationId: row.id, template: n.template, channel: n.channel ?? "sms", status: n.status ?? "queued" });
  return row?.id ?? null;
}

// ---------------------------------------------------------------- recipient, language, channel

/**
 * The recipient's language (Phase 5 §30, §54): their own choice, else the
 * language they use in the customer app, else English. Never the merchant's.
 */
async function recipient(db: Executor, shopId: string, accountId: string) {
  const [r] = await db
    .select({
      phone: customers.phone,
      email: customers.email,
      smsOptOut: customers.smsOptOut,
      preferredLocale: customers.preferredLocale,
      preferredChannel: customers.preferredChannel,
      userLocale: users.locale,
      accountName: customerAccounts.displayName,
      shopName: shops.name,
    })
    .from(customerAccounts)
    .innerJoin(customers, eq(customers.id, customerAccounts.customerId))
    .innerJoin(shops, eq(shops.id, customerAccounts.shopId))
    .leftJoin(users, eq(users.phone, customers.phone))
    .where(and(eq(customerAccounts.id, accountId), eq(customerAccounts.shopId, shopId)))
    .limit(1);
  if (!r) return null;
  return { ...r, locale: (r.preferredLocale ?? r.userLocale ?? DEFAULT_LOCALE) as Locale };
}

/** Preferred channel when it is configured and has an address; else SMS. */
function chooseChannel(r: { preferredChannel: Channel; email: string | null }): Channel {
  const available = configuredChannels();
  const usable = (c: Channel) => available.includes(c) && (c !== "email" || Boolean(r.email));
  return usable(r.preferredChannel) ? r.preferredChannel : "sms";
}

// ---------------------------------------------------------------- dispatch (events → messages)

type EventRow = typeof domainEvents.$inferSelect;
const NOTIFYING_EVENTS = [
  "CreditPosted",
  "PaymentPosted",
  "TransactionReversed",
  "CustomerCreated",
  "DigitalPaymentSucceeded",
  "DigitalPaymentFailed",
] as const;

async function messageFor(db: Executor, e: EventRow) {
  const p = e.payload as Record<string, unknown>;
  if (p.notifyRequested !== true) return null;
  const accountId = e.type === "CustomerCreated" ? e.aggregateId : String(p.accountId ?? "");
  const r = await recipient(db, e.shopId, accountId);
  if (!r) return null;
  const base = { shop: r.shopName, accountName: r.accountName };
  let template: NotificationTemplate;
  let payload: Payload;
  let transactionId: string | undefined;
  switch (e.type) {
    case "CreditPosted":
    case "PaymentPosted": {
      template = e.type === "CreditPosted" ? "credit" : "payment";
      transactionId = e.aggregateId;
      const limit = typeof p.creditLimitMinor === "number" ? p.creditLimitMinor : null;
      payload = {
        ...base,
        amountMinor: Number(p.amountMinor),
        balanceMinor: Number(p.balanceAfterMinor),
        reference: String(p.reference),
        at: String(p.postedAt ?? e.createdAt.toISOString()),
        // "Credit limit reached" travels in the credit message instead of a second SMS.
        limitReached: template === "credit" && limit !== null && limit > 0 && Number(p.balanceAfterMinor) >= limit,
        creditLimitMinor: limit,
      };
      break;
    }
    case "TransactionReversed":
      template = "reversal";
      transactionId = String(p.reversalTransactionId ?? "") || undefined;
      payload = { ...base, balanceMinor: Number(p.balanceAfterMinor), date: String(p.originalOccurredAt ?? ""), at: String(p.postedAt ?? e.createdAt.toISOString()) };
      break;
    case "CustomerCreated":
      template = "welcome";
      payload = { ...base };
      break;
    case "DigitalPaymentSucceeded":
      template = "digital_payment_succeeded";
      transactionId = String(p.ledgerTransactionId ?? "") || undefined;
      payload = {
        ...base,
        amountMinor: Number(p.amountMinor),
        balanceMinor: Number(p.balanceAfterMinor),
        reference: String(p.reference),
        at: String(p.postedAt ?? e.createdAt.toISOString()),
        paymentId: e.aggregateId,
      };
      break;
    case "DigitalPaymentFailed":
      template = "digital_payment_failed";
      payload = { ...base, amountMinor: Number(p.amountMinor), paymentId: e.aggregateId, at: e.createdAt.toISOString() };
      break;
    default:
      return null;
  }
  return { r, locale: r.locale, template, payload, accountId, transactionId, channel: chooseChannel(r) };
}

/**
 * Turns committed domain events into queued messages. Each event is claimed
 * with FOR UPDATE SKIP LOCKED and marked published in the same transaction
 * as its message, so two workers never produce two messages for one event.
 */
export const MAX_DISPATCH_ATTEMPTS = 5;

export async function dispatchDomainEvents(db: Db, limit = 100): Promise<{ events: number; queued: number; skipped: number; failed: number }> {
  return db.transaction(async (tx) => {
    const events = await tx
      .select()
      .from(domainEvents)
      // Events that failed MAX_DISPATCH_ATTEMPTS times are dead-lettered (kept, visible on health), never retried forever.
      .where(and(isNull(domainEvents.publishedAt), lt(domainEvents.dispatchAttempts, MAX_DISPATCH_ATTEMPTS)))
      .orderBy(asc(domainEvents.createdAt))
      .limit(limit)
      .for("update", { skipLocked: true });
    let queued = 0;
    let skipped = 0;
    let failed = 0;
    for (const e of events) {
      // Each event in its own savepoint (Phase 16 §20): one poison event can no longer roll back
      // the whole batch run after run and block every message behind it.
      try {
        const r = await tx.transaction(async (sp) => {
          let q = 0;
          let k = 0;
          if ((NOTIFYING_EVENTS as readonly string[]).includes(e.type)) {
            const m = await messageFor(sp, e);
            if (m) {
              const optedOut = m.r.smsOptOut;
              await enqueueNotification(sp, {
                shopId: e.shopId,
                recipientPhone: m.r.phone,
                template: m.template,
                locale: m.locale,
                channel: m.channel,
                payload: m.payload,
                eventId: e.id,
                accountId: m.accountId,
                transactionId: m.transactionId,
                status: optedOut ? "skipped" : "queued",
                lastError: optedOut ? "opted_out" : undefined,
              });
              if (optedOut) k++;
              else q++;
            }
          }
          await enqueueWebhooksForEvent(sp, e);
          await sp.update(domainEvents).set({ publishedAt: new Date() }).where(eq(domainEvents.id, e.id));
          return { q, k };
        });
        queued += r.q;
        skipped += r.k;
      } catch (error) {
        failed++;
        const attempts = e.dispatchAttempts + 1;
        await tx
          .update(domainEvents)
          .set({ dispatchAttempts: attempts, dispatchError: (error instanceof Error ? error.message : "dispatch_failed").slice(0, 200) })
          .where(eq(domainEvents.id, e.id));
        (attempts >= MAX_DISPATCH_ATTEMPTS ? log.error : log.warn)("event.dispatch_failed", { eventId: e.id, type: e.type, attempts, deadLetter: attempts >= MAX_DISPATCH_ATTEMPTS, error });
      }
    }
    return { events: events.length, queued, skipped, failed };
  });
}

// ---------------------------------------------------------------- rendering

const appUrl = () => process.env.APP_URL?.replace(/\/$/, "") ?? "";

/** Template + variables for a stored notification (variables formatted in the recipient's language). */
export function messageTemplate(template: string, locale: Locale, p: Record<string, unknown>): { id: TemplateId; vars: Record<string, string> }[] {
  const money = (v: unknown) => formatMoney(Number(v ?? 0), locale);
  const when = typeof p.at === "string" && p.at ? formatWhen(p.at, locale) : "";
  const shopName = String(p.shop ?? "");
  switch (template) {
    case "credit": {
      const parts: { id: TemplateId; vars: Record<string, string> }[] = [
        { id: "credit_added", vars: { shopName, when, amount: money(p.amountMinor), balance: money(p.balanceMinor), reference: String(p.reference ?? "") } },
      ];
      if (p.limitReached) parts.push({ id: "credit_limit_reached", vars: { limit: money(p.creditLimitMinor) } });
      return parts;
    }
    case "payment":
      return Number(p.balanceMinor) === 0
        ? [{ id: "payment_settled", vars: { shopName, when, amount: money(p.amountMinor), reference: String(p.reference ?? "") } }]
        : [{ id: "payment_recorded", vars: { shopName, when, amount: money(p.amountMinor), balance: money(p.balanceMinor), reference: String(p.reference ?? "") } }];
    case "digital_payment_succeeded":
      return [{ id: "digital_payment_succeeded", vars: { shopName, when, amount: money(p.amountMinor), balance: money(p.balanceMinor), reference: String(p.reference ?? "") } }];
    case "digital_payment_failed":
      return [{ id: "digital_payment_failed", vars: { shopName, amount: money(p.amountMinor) } }];
    case "reversal":
      return [{ id: "transaction_reversed", vars: { shopName, date: typeof p.date === "string" && p.date ? formatWhen(p.date, locale) : "—", balance: money(p.balanceMinor) } }];
    case "welcome":
      return appUrl() ? [{ id: "customer_created_link", vars: { shopName, url: `${appUrl()}/c` } }] : [{ id: "customer_created", vars: { shopName } }];
    case "reminder":
      return [{ id: "payment_reminder", vars: { shopName, balance: money(p.balanceMinor) } }];
    default:
      throw new Error(`unknown template ${template}`);
  }
}

/**
 * Message text, rendered at send time from the stored, authoritative payload.
 * Bidi isolate marks (U+2066–2069) that formatters may add are removed: on
 * SMS they cost characters and older phones show them as boxes.
 */
export function renderMessage(template: string, locale: Locale, p: Record<string, unknown>): string {
  return messageTemplate(template, locale, p)
    .map((part) => renderTemplate(locale, part.id, part.vars))
    .join(" ")
    .replace(/[⁦-⁩]/g, "");
}

// ---------------------------------------------------------------- delivery

/**
 * Sends due messages. Rows are claimed (status → processing, attempts + 1,
 * lease in next_attempt_at) before the provider call, so a concurrent worker
 * skips them and a crashed worker's rows come back after the lease. Each
 * attempt is recorded in notification_attempts. Retries are bounded.
 * `provider` overrides the SMS adapter (tests); null means "SMS not configured".
 */
export async function deliverQueuedNotifications(
  db: Db,
  opts: { provider?: SmsProvider | null; limit?: number; now?: Date } = {},
): Promise<{ sent: number; failed: number; retrying: number; skipped: number }> {
  const now = opts.now ?? new Date();
  const adapterFor = (channel: Channel): ChannelAdapter | null => {
    if (channel === "sms" && opts.provider !== undefined) {
      const p = opts.provider;
      return p ? { channel: "sms", provider: p.name, send: (d, m) => p.send(d, m.to, m.body) } : null;
    }
    return channelAdapter(channel);
  };
  const claimed = await db.transaction(async (tx) => {
    const due = await tx
      .select({ id: notifications.id })
      .from(notifications)
      .where(and(inArray(notifications.status, ["queued", "retrying", "processing"]), lte(notifications.nextAttemptAt, now)))
      .orderBy(asc(notifications.nextAttemptAt))
      .limit(opts.limit ?? 50)
      .for("update", { skipLocked: true });
    if (!due.length) return [];
    return tx
      .update(notifications)
      .set({ status: "processing", attempts: sql`${notifications.attempts} + 1`, nextAttemptAt: new Date(now.getTime() + LEASE_MS) })
      .where(inArray(notifications.id, due.map((d) => d.id)))
      .returning();
  });

  const out = { sent: 0, failed: 0, retrying: 0, skipped: 0 };
  for (const n of claimed) {
    const setStatus = (to: NotificationStatus, extra: Partial<typeof notifications.$inferInsert> = {}) =>
      db
        .update(notifications)
        .set({ status: to, ...extra })
        .where(and(eq(notifications.id, n.id), eq(notifications.status, "processing")));

    // The customer may have opted out after the message was queued.
    const [person] = await db.select({ smsOptOut: customers.smsOptOut, email: customers.email }).from(customers).where(eq(customers.phone, n.recipientPhone)).limit(1);
    if (person?.smsOptOut) {
      await setStatus("skipped", { lastError: "opted_out" });
      out.skipped++;
      continue;
    }
    // Phase 19: the customer withdrew contact sharing from THIS shop (network consent), or the shop is a partner sandbox.
    const [shopRow] = n.shopId ? await db.select({ isSandbox: shops.isSandbox }).from(shops).where(eq(shops.id, n.shopId)).limit(1) : [];
    if (n.shopId && (shopRow?.isSandbox || (await contactRevoked(db, n.recipientPhone, n.shopId)))) {
      await setStatus("skipped", { lastError: shopRow?.isSandbox ? "sandbox_shop" : "consent_revoked" });
      out.skipped++;
      continue;
    }
    const adapter = adapterFor(n.channel);
    if (!adapter) {
      // Channel not configured: say so, never pretend it was sent.
      await setStatus("skipped", { lastError: "provider_unavailable" });
      log.warn("notification.skipped", { notificationId: n.id, channel: n.channel, reason: "provider_unavailable" });
      out.skipped++;
      continue;
    }
    const startedAt = new Date();
    const to = n.channel === "email" ? (person?.email ?? "") : n.recipientPhone;
    try {
      const parts = messageTemplate(n.template, n.locale, n.payload as Record<string, unknown>);
      const body = renderMessage(n.template, n.locale, n.payload as Record<string, unknown>);
      const subject = n.channel === "email" ? renderTemplate(n.locale, "emailSubject", { shopName: parts[0]?.vars.shopName || "KREDI" }) : undefined;
      // Breaker per channel/provider + hard timeout: a hanging provider cannot hold the worker (Phase 16 §23–24).
      const { providerReference } = await withBreaker(`notify:${n.channel}:${adapter.provider}`, () =>
        withTimeout(adapter.send(db, { to, body, subject, idempotencyKey: `${n.id}:${n.attempts}` }), PROVIDER_TIMEOUT_MS, "provider_timeout"),
      );
      await db.insert(notificationAttempts).values({
        notificationId: n.id,
        attemptNo: n.attempts,
        channel: n.channel,
        provider: adapter.provider,
        status: "sent",
        providerReference,
        startedAt,
        finishedAt: new Date(),
      });
      await setStatus("sent", { sentAt: new Date(), providerReference, lastError: null });
      out.sent++;
      log.info("notification.sent", { notificationId: n.id, channel: n.channel, provider: adapter.provider, attempt: n.attempts, ms: Date.now() - startedAt.getTime() });
      await track(db, "notification_sent", { shop: n.shopId ? { id: n.shopId } : undefined }, { template: n.template, attempts: n.attempts, channel: n.channel });
    } catch (e) {
      const final = n.attempts >= MAX_ATTEMPTS;
      // An open circuit counts as an attempt (not sent, provider known down): retries stay bounded
      // and the message ends FAILED (manually retryable) instead of waiting forever.
      const error = (e instanceof CircuitOpenError ? "circuit_open" : e instanceof Error ? e.message : "send_failed").slice(0, 200);
      await db
        .insert(notificationAttempts)
        .values({ notificationId: n.id, attemptNo: n.attempts, channel: n.channel, provider: adapter.provider, status: "failed", error, startedAt, finishedAt: new Date() })
        .onConflictDoNothing();
      await setStatus(final ? "failed" : "retrying", { lastError: error, nextAttemptAt: new Date(now.getTime() + backoffMs(n.attempts)) });
      log.warn("notification.failed", { notificationId: n.id, channel: n.channel, attempt: n.attempts, final });
      if (final) {
        out.failed++;
        await track(db, "notification_failed", { shop: n.shopId ? { id: n.shopId } : undefined }, { template: n.template, attempts: n.attempts, channel: n.channel });
      } else out.retrying++;
    }
  }
  return out;
}

/** Both steps; safe to call from several places at once. Never throws. */
export async function processNotifications(db: Db, opts: { provider?: SmsProvider | null } = {}) {
  try {
    const dispatched = await dispatchDomainEvents(db);
    const delivered = await deliverQueuedNotifications(db, opts);
    return { dispatched, delivered };
  } catch (e) {
    log.error("notification.process_failed", { error: e });
    return null;
  }
}

/** Authorized manual retry of a failed message (admin): back to queued, attempts reset. */
export async function retryNotification(db: Db, notificationId: string) {
  const [n] = await db
    .update(notifications)
    .set({ status: "queued", attempts: 0, nextAttemptAt: new Date(), lastError: null })
    .where(and(eq(notifications.id, notificationId), inArray(notifications.status, ["failed", "skipped"])))
    .returning({ id: notifications.id, shopId: notifications.shopId });
  return { requeued: Boolean(n) };
}

/**
 * Provider delivery receipt. The only path to "delivered". A receipt for an
 * unknown reference changes nothing; a receipt never moves a message
 * backwards (delivered stays delivered).
 */
export async function recordDeliveryReceipt(db: Db, providerReference: string, status: "delivered" | "failed", at = new Date()) {
  const [n] = await db
    .update(notifications)
    .set(status === "delivered" ? { status: "delivered", deliveredAt: at } : { status: "failed", lastError: "provider_reported_failure" })
    .where(and(eq(notifications.providerReference, providerReference), eq(notifications.status, "sent")))
    .returning({ id: notifications.id, shopId: notifications.shopId });
  if (n) {
    await writeAudit(db, {
      shopId: n.shopId,
      actorUserId: null,
      action: "notification.delivery_receipt",
      entityType: "notification",
      entityId: n.id,
      metadata: { status },
    });
  }
  return { updated: Boolean(n) };
}

// ---------------------------------------------------------------- reads

export async function listShopNotifications(db: Executor, shopId: string, limit = 50) {
  return db
    .select({
      id: notifications.id,
      template: notifications.template,
      status: notifications.status,
      channel: notifications.channel,
      lastError: notifications.lastError,
      payload: notifications.payload,
      accountId: notifications.accountId,
      transactionId: notifications.transactionId,
      createdAt: notifications.createdAt,
      sentAt: notifications.sentAt,
      deliveredAt: notifications.deliveredAt,
    })
    .from(notifications)
    .where(eq(notifications.shopId, shopId))
    .orderBy(desc(notifications.createdAt))
    .limit(limit);
}

/** The message about one transaction, if any (shop-scoped). */
export async function notificationForTransaction(db: Executor, shopId: string, transactionId: string) {
  const [n] = await db
    .select({ status: notifications.status, lastError: notifications.lastError, sentAt: notifications.sentAt, deliveredAt: notifications.deliveredAt })
    .from(notifications)
    .where(and(eq(notifications.shopId, shopId), eq(notifications.transactionId, transactionId)))
    .limit(1);
  return n ?? null;
}

export type MessageState = "queued" | "sent" | "delivered" | "failed" | "opted_out" | "no_provider" | "none";

/**
 * What the merchant may truthfully say about the customer message for one
 * transaction. Before the dispatcher has run, the event itself says whether a
 * message was requested ("queued"); "delivered" only after a provider receipt.
 */
export async function messageStateForTransaction(db: Executor, shopId: string, transactionId: string): Promise<MessageState> {
  const n = await notificationForTransaction(db, shopId, transactionId);
  if (n) {
    if (n.status === "skipped") return n.lastError === "opted_out" ? "opted_out" : "no_provider";
    if (n.status === "processing" || n.status === "retrying") return "queued";
    return n.status;
  }
  const [e] = await db
    .select({ payload: domainEvents.payload, publishedAt: domainEvents.publishedAt })
    .from(domainEvents)
    .where(
      and(
        eq(domainEvents.shopId, shopId),
        or(
          and(eq(domainEvents.aggregateId, transactionId), inArray(domainEvents.type, ["CreditPosted", "PaymentPosted"])),
          and(eq(domainEvents.type, "TransactionReversed"), sql`${domainEvents.payload} ->> 'reversalTransactionId' = ${transactionId}`),
          and(eq(domainEvents.type, "DigitalPaymentSucceeded"), sql`${domainEvents.payload} ->> 'ledgerTransactionId' = ${transactionId}`),
        ),
      ),
    )
    .limit(1);
  const requested = (e?.payload as { notifyRequested?: boolean } | undefined)?.notifyRequested === true;
  return requested && !e?.publishedAt ? "queued" : "none";
}

/** Messages about one account (merchant profile), newest first. */
export async function notificationsForAccount(db: Executor, shopId: string, accountId: string, limit = 5) {
  return db
    .select({ id: notifications.id, template: notifications.template, status: notifications.status, lastError: notifications.lastError, createdAt: notifications.createdAt })
    .from(notifications)
    .where(and(eq(notifications.shopId, shopId), eq(notifications.accountId, accountId)))
    .orderBy(desc(notifications.createdAt))
    .limit(limit);
}
