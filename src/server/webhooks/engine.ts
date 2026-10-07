import "server-only";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { createHmac } from "node:crypto";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { Db, Executor } from "../db/client";
import { domainEvents, merchantPartnerInstallations, partnerApps, webhookDeliveries, webhooks } from "../db/schema";
import { decryptAtRest } from "../secret";
import { log } from "../log";
import { inc } from "../metrics";
import { currentContext, newSpanId, traceparent } from "../observability/context";

/**
 * Outbound webhooks (Phase 14, rebuilt in Phase 16 §28–§30).
 *
 * Producer: dispatchDomainEvents → enqueueWebhooksForEvent, in the same
 * transaction that marks the event published. One delivery per (webhook,
 * event) — a unique index makes a re-dispatch a no-op.
 *
 * Consumer: processWebhookDeliveries. Claims due rows with SKIP LOCKED and a
 * LEASE (next_attempt_at = now + lease, attempts + 1) in a short
 * transaction, then calls the endpoint OUTSIDE any transaction. A worker
 * that crashes mid-call leaves the row to be re-claimed after the lease.
 * Retries: exponential backoff with jitter, MAX_ATTEMPTS, then `dead`
 * (dead letter: kept, visible, manually retryable). Receivers must
 * de-duplicate on the event id (`X-Kredi-Event-Id`): delivery is
 * at-least-once.
 *
 * Webhooks are notifications OUT of KREDI. They never change the ledger and
 * a failing endpoint never blocks or fails a financial operation.
 */

export const WEBHOOK_EVENT_TYPES = ["CreditPosted", "PaymentPosted", "TransactionReversed", "CustomerCreated", "DigitalPaymentSucceeded", "DigitalPaymentFailed", "PaymentRefunded", "NetworkConnectionCreated", "NetworkConnectionRevoked"] as const;
export type WebhookEventType = (typeof WEBHOOK_EVENT_TYPES)[number];

/** Public, versioned payload: an allow-list of fields, never internal flags or free text. */
const PUBLIC_FIELDS = [
  "accountId",
  "transactionId",
  "ledgerTransactionId",
  "reversalTransactionId",
  "refundId",
  "reference",
  "type",
  "amountMinor",
  "effectMinor",
  "balanceAfterMinor",
  "balanceMinor",
  "currency",
  "status",
  "occurredAt",
  "postedAt",
] as const;
export const WEBHOOK_PAYLOAD_VERSION = 1;

export const MAX_ATTEMPTS = 8;
const LEASE_MS = 60_000;
const TIMEOUT_MS = 10_000;
/** Consecutive failures after which an endpoint is marked failing and paced (endpoint circuit breaker). */
const FAILING_AFTER = 10;
const FAILING_PACE_MS = 15 * 60_000;
/** Per-endpoint cap per run: one slow or broken tenant cannot take the whole batch (noisy neighbour). */
const PER_WEBHOOK_PER_RUN = 10;

export function backoffMs(attempt: number, random: () => number = Math.random): number {
  // 30s, 1m, 2m, 4m … capped at 6h, ±20% jitter so retries do not synchronise.
  const base = Math.min(30_000 * 2 ** Math.max(0, attempt - 1), 6 * 3_600_000);
  return Math.round(base * (0.8 + random() * 0.4));
}

export function publicPayload(event: { id: string; type: string; shopId: string; aggregateId: string; payload: unknown; createdAt: Date }) {
  const src = (event.payload ?? {}) as Record<string, unknown>;
  const data: Record<string, unknown> = {};
  for (const k of PUBLIC_FIELDS) if (k in src) data[k] = src[k];
  return { id: event.id, type: event.type, version: WEBHOOK_PAYLOAD_VERSION, shopId: event.shopId, objectId: event.aggregateId, createdAt: event.createdAt.toISOString(), data };
}

/**
 * Phase 19 §44: what a PARTNER endpoint receives — identifiers only. The
 * partner fetches what its scopes allow through the partner API, where the
 * access is checked and logged.
 */
export function partnerPayload(event: { id: string; type: string; shopId: string; aggregateId: string; createdAt: Date }) {
  return { id: event.id, type: event.type, version: WEBHOOK_PAYLOAD_VERSION, shopId: event.shopId, objectId: event.aggregateId, createdAt: event.createdAt.toISOString() };
}

export async function enqueueWebhooksForEvent(tx: Executor, event: typeof domainEvents.$inferSelect): Promise<number> {
  if (!(WEBHOOK_EVENT_TYPES as readonly string[]).includes(event.type)) return 0;
  const hooks = await tx
    .select({ id: webhooks.id, events: webhooks.events, partnerAppId: webhooks.partnerAppId })
    .from(webhooks)
    .where(and(eq(webhooks.shopId, event.shopId), inArray(webhooks.status, ["active", "failing"])))
    .limit(20);
  let targets = hooks.filter((h) => !h.events?.length || h.events.includes("*") || h.events.includes(event.type));
  // Partner endpoints only while the installation is active and holds webhook:receive.
  const partnerIds = targets.filter((h) => h.partnerAppId).map((h) => h.partnerAppId!);
  if (partnerIds.length) {
    const ok = await tx
      .select({ partnerAppId: merchantPartnerInstallations.partnerAppId })
      .from(merchantPartnerInstallations)
      .innerJoin(partnerApps, eq(partnerApps.id, merchantPartnerInstallations.partnerAppId))
      .where(and(eq(merchantPartnerInstallations.shopId, event.shopId), eq(merchantPartnerInstallations.status, "active"), inArray(merchantPartnerInstallations.partnerAppId, partnerIds), inArray(partnerApps.lifecycleStatus, ["sandbox", "active"]), sql`${merchantPartnerInstallations.scopes} ? 'webhook:receive'`, sql`${partnerApps.scopes} ? 'webhook:receive'`));
    const allowed = new Set(ok.map((r) => r.partnerAppId));
    targets = targets.filter((h) => !h.partnerAppId || allowed.has(h.partnerAppId));
  }
  if (!targets.length) return 0;
  const payload = publicPayload(event);
  const minimal = partnerPayload(event);
  const traceId = currentContext()?.traceId ?? null;
  const rows = await tx
    .insert(webhookDeliveries)
    .values(targets.map((h) => ({ webhookId: h.id, shopId: event.shopId, eventId: event.id, eventType: event.type, requestPayload: h.partnerAppId ? minimal : payload, traceId })))
    .onConflictDoNothing()
    .returning({ id: webhookDeliveries.id });
  return rows.length;
}

// ---------------------------------------------------------------- SSRF guard

function privateV4(ip: string): boolean {
  const [a, b] = ip.split(".").map(Number) as [number, number];
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
}
function privateV6(ip: string): boolean {
  const x = ip.toLowerCase();
  if (x.startsWith("::ffff:")) return privateV4(x.slice(7));
  return x === "::1" || x === "::" || x.startsWith("fc") || x.startsWith("fd") || x.startsWith("fe8") || x.startsWith("fe9") || x.startsWith("fea") || x.startsWith("feb") || x.startsWith("ff");
}
export function isPrivateAddress(ip: string): boolean {
  const v = isIP(ip);
  return v === 4 ? privateV4(ip) : v === 6 ? privateV6(ip) : true;
}

/** Static checks at registration time. */
export function validateWebhookUrl(raw: string): { ok: true; url: URL } | { ok: false; reason: string } {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: "invalid_url" };
  }
  if (url.protocol !== "https:") return { ok: false, reason: "https_required" };
  if (url.username || url.password) return { ok: false, reason: "credentials_in_url" };
  if (url.port && url.port !== "443" && url.port !== "8443") return { ok: false, reason: "port_not_allowed" };
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return { ok: false, reason: "private_host" };
  if (isIP(host) && isPrivateAddress(host)) return { ok: false, reason: "private_host" };
  if (raw.length > 500) return { ok: false, reason: "too_long" };
  return { ok: true, url };
}

export type Resolver = (host: string) => Promise<string[]>;
const dnsResolver: Resolver = async (host) => (await lookup(host, { all: true, verbatim: true })).map((a) => a.address);

/** Delivery-time check: every resolved address must be public (blocks DNS pointing at internal networks). */
export async function assertDeliverable(rawUrl: string, resolve: Resolver = dnsResolver): Promise<void> {
  const v = validateWebhookUrl(rawUrl);
  if (!v.ok) throw new Error(`webhook url refused: ${v.reason}`);
  if (process.env.KREDI_WEBHOOK_ALLOW_PRIVATE === "1" && process.env.NODE_ENV !== "production") return;
  const host = v.url.hostname.replace(/^\[|\]$/g, "");
  const addrs = isIP(host) ? [host] : await resolve(host);
  if (!addrs.length || addrs.some(isPrivateAddress)) throw new Error("webhook url refused: private_address");
}

// ---------------------------------------------------------------- signing

/** `X-Kredi-Signature: t=<unix>,v1=<hex HMAC-SHA256(secret, "<t>.<body>")>`; receivers reject old t (replay). */
export function signPayload(secret: string, body: string, t: number): string {
  return `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`;
}

// ---------------------------------------------------------------- consumer

export type Sender = (url: string, init: { headers: Record<string, string>; body: string; signal: AbortSignal }) => Promise<{ status: number }>;
const httpSender: Sender = async (url, init) => {
  const res = await fetch(url, { method: "POST", headers: init.headers, body: init.body, signal: init.signal, redirect: "manual" });
  await res.body?.cancel().catch(() => {}); // the response body is never stored
  return { status: res.status };
};

interface Claimed {
  id: string;
  webhookId: string;
  eventId: string;
  eventType: string;
  attempts: number;
  requestPayload: unknown;
  traceId: string | null;
  url: string;
  secretCiphertext: string;
  failureCount: number;
}

export async function claimDue(db: Db, limit: number): Promise<Claimed[]> {
  // Window functions cannot be combined with FOR UPDATE: lock first, rank second.
  // Deliveries of a disabled endpoint are never claimed (they stay pending, reviewable).
  const res = (await db.execute(sql`
    with locked as (
      select d.id, d.webhook_id, d.next_attempt_at
      from webhook_deliveries d join webhooks w on w.id = d.webhook_id and w.status <> 'disabled'
      where d.status = 'pending' and d.next_attempt_at <= now()
      order by d.next_attempt_at
      limit ${limit * 4}
      for update of d skip locked
    ), picked as (
      select id from (select id, next_attempt_at, row_number() over (partition by webhook_id order by next_attempt_at) as rn from locked) r
      where rn <= ${PER_WEBHOOK_PER_RUN}
      order by next_attempt_at
      limit ${limit}
    )
    update webhook_deliveries d
    set attempts = d.attempts + 1, next_attempt_at = now() + make_interval(secs => ${LEASE_MS / 1000}), updated_at = now()
    from picked, webhooks w
    where d.id = picked.id and w.id = d.webhook_id
    returning d.id, d.webhook_id as "webhookId", d.event_id as "eventId", d.event_type as "eventType", d.attempts,
      d.request_payload as "requestPayload", d.trace_id as "traceId", w.url, w.secret_ciphertext as "secretCiphertext",
      w.failure_count as "failureCount"`)) as unknown as { rows: Claimed[] };
  return res.rows;
}

async function attempt(d: Claimed, send: Sender, resolve: Resolver): Promise<{ ok: boolean; status: number | null; error: string | null }> {
  const body = JSON.stringify(d.requestPayload);
  try {
    await assertDeliverable(d.url, resolve);
    const secret = decryptAtRest(d.secretCiphertext);
    const t = Math.floor(Date.now() / 1000);
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "User-Agent": "Kredi-Webhooks/1",
      "X-Kredi-Signature": signPayload(secret, body, t),
      "X-Kredi-Event": d.eventType,
      "X-Kredi-Event-Id": d.eventId,
      "X-Kredi-Delivery": d.id,
      ...(d.traceId ? { traceparent: traceparent({ traceId: d.traceId, spanId: newSpanId() }) } : {}),
    };
    const res = await send(d.url, { headers, body, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (res.status >= 200 && res.status < 300) return { ok: true, status: res.status, error: null };
    return { ok: false, status: res.status, error: `http_${res.status}` };
  } catch (e) {
    const name = e instanceof Error ? (e.name === "TimeoutError" || e.name === "AbortError" ? "timeout" : e.message.slice(0, 120)) : "error";
    return { ok: false, status: null, error: name };
  }
}

export async function processWebhookDeliveries(db: Db, opts: { limit?: number; send?: Sender; resolve?: Resolver; concurrency?: number } = {}) {
  const claimed = await claimDue(db, opts.limit ?? 50);
  const send = opts.send ?? httpSender;
  const resolve = opts.resolve ?? dnsResolver;
  let delivered = 0;
  let failed = 0;
  let dead = 0;
  const queue = [...claimed];
  const workers = Array.from({ length: Math.min(opts.concurrency ?? 5, queue.length) }, async () => {
    for (let d = queue.shift(); d; d = queue.shift()) {
      const r = await attempt(d, send, resolve);
      if (r.ok) {
        delivered++;
        inc("outbound_webhook_delivered");
        await db.transaction(async (tx) => {
          await tx.update(webhookDeliveries).set({ status: "delivered", responseStatus: r.status, lastError: null, deliveredAt: new Date(), updatedAt: new Date() }).where(eq(webhookDeliveries.id, d.id));
          await tx.update(webhooks).set({ failureCount: 0, status: sql`case when ${webhooks.status} = 'failing' then 'active'::webhook_status else ${webhooks.status} end` }).where(eq(webhooks.id, d.webhookId));
        });
        continue;
      }
      const isDead = d.attempts >= MAX_ATTEMPTS;
      const failingEndpoint = d.failureCount + 1 >= FAILING_AFTER;
      const delay = Math.max(backoffMs(d.attempts), failingEndpoint ? FAILING_PACE_MS : 0);
      await db.transaction(async (tx) => {
        await tx
          .update(webhookDeliveries)
          .set({ status: isDead ? "dead" : "pending", responseStatus: r.status, lastError: r.error, nextAttemptAt: new Date(Date.now() + (isDead ? 0 : delay)), updatedAt: new Date() })
          .where(eq(webhookDeliveries.id, d.id));
        await tx
          .update(webhooks)
          .set({ failureCount: sql`${webhooks.failureCount} + 1`, status: sql`case when ${webhooks.status} = 'active' and ${webhooks.failureCount} + 1 >= ${FAILING_AFTER} then 'failing'::webhook_status else ${webhooks.status} end` })
          .where(eq(webhooks.id, d.webhookId));
      });
      if (isDead) {
        dead++;
        inc("outbound_webhook_dead");
        log.warn("webhook.dead_letter", { deliveryId: d.id, webhookId: d.webhookId, eventType: d.eventType, attempts: d.attempts, lastError: r.error });
      } else {
        failed++;
        inc("outbound_webhook_failed");
      }
    }
  });
  await Promise.all(workers);
  return { claimed: claimed.length, delivered, failed, dead };
}

// ---------------------------------------------------------------- operator / merchant tools

/** Manual retry of a dead or pending delivery (merchant for its own shop, or a platform operator). */
export async function retryDelivery(db: Executor, deliveryId: string, scope: { shopId?: string }): Promise<boolean> {
  const rows = await db
    .update(webhookDeliveries)
    .set({ status: "pending", nextAttemptAt: new Date(), attempts: 0, updatedAt: new Date() })
    .where(and(eq(webhookDeliveries.id, deliveryId), inArray(webhookDeliveries.status, ["dead", "pending"]), ...(scope.shopId ? [eq(webhookDeliveries.shopId, scope.shopId)] : [])))
    .returning({ id: webhookDeliveries.id });
  return rows.length > 0;
}

/**
 * Replay: a NEW delivery of the same event (same event id, so the receiver
 * de-duplicates), linked to the original. Never re-emits the domain event
 * and never touches the ledger.
 */
export async function replayDelivery(db: Executor, deliveryId: string, scope: { shopId?: string }): Promise<string | null> {
  const [orig] = await db
    .select()
    .from(webhookDeliveries)
    .where(and(eq(webhookDeliveries.id, deliveryId), ...(scope.shopId ? [eq(webhookDeliveries.shopId, scope.shopId)] : [])))
    .limit(1);
  if (!orig) return null;
  const [row] = await db
    .insert(webhookDeliveries)
    .values({ webhookId: orig.webhookId, shopId: orig.shopId, eventId: orig.eventId, eventType: orig.eventType, requestPayload: orig.requestPayload, replayOf: orig.id, traceId: currentContext()?.traceId ?? null })
    .returning({ id: webhookDeliveries.id });
  return row!.id;
}

export async function deliveryStats(db: Executor, sinceHours = 24) {
  const [r] = await db
    .select({
      pending: sql<number>`count(*) filter (where status = 'pending')::int`,
      overdue: sql<number>`count(*) filter (where status = 'pending' and next_attempt_at < now() - interval '10 minutes')::int`,
      delivered: sql<number>`count(*) filter (where status = 'delivered' and delivered_at > now() - make_interval(hours => ${sinceHours}))::int`,
      dead: sql<number>`count(*) filter (where status = 'dead')::int`,
      retried: sql<number>`count(*) filter (where attempts > 1 and created_at > now() - make_interval(hours => ${sinceHours}))::int`,
      p95DeliveryMs: sql<number | null>`(percentile_cont(0.95) within group (order by extract(epoch from (delivered_at - created_at)) * 1000) filter (where status = 'delivered' and delivered_at > now() - make_interval(hours => ${sinceHours})))::int`,
    })
    .from(webhookDeliveries);
  return r!;
}

export async function listDeliveries(db: Executor, shopId: string, opts: { status?: "pending" | "delivered" | "dead"; limit?: number } = {}) {
  return db
    .select({
      id: webhookDeliveries.id,
      webhookId: webhookDeliveries.webhookId,
      eventId: webhookDeliveries.eventId,
      eventType: webhookDeliveries.eventType,
      status: webhookDeliveries.status,
      attempts: webhookDeliveries.attempts,
      responseStatus: webhookDeliveries.responseStatus,
      lastError: webhookDeliveries.lastError,
      nextAttemptAt: webhookDeliveries.nextAttemptAt,
      replayOf: webhookDeliveries.replayOf,
      createdAt: webhookDeliveries.createdAt,
      deliveredAt: webhookDeliveries.deliveredAt,
    })
    .from(webhookDeliveries)
    .where(and(eq(webhookDeliveries.shopId, shopId), ...(opts.status ? [eq(webhookDeliveries.status, opts.status)] : [])))
    .orderBy(desc(webhookDeliveries.createdAt))
    .limit(Math.min(opts.limit ?? 50, 200));
}

