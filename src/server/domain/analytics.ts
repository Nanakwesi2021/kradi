import "server-only";
import type { Executor } from "../db/client";
import { productEvents } from "../db/schema";
import { log } from "../log";

/**
 * Product analytics (Phase 4 §52–53). Allow-listed names and allow-listed
 * property shapes only, so a careless caller cannot log a phone, a name, an
 * amount or an OTP. Analytics never replaces the audit log, and a failure
 * here never fails the user's action.
 */
export const PRODUCT_EVENTS = [
  "customer_created",
  "customer_viewed",
  "credit_posted",
  "payment_posted",
  "transaction_reversed",
  "qr_scan_started",
  "qr_scan_completed",
  "qr_scan_failed",
  "offline_transaction_queued",
  "sync_completed",
  "sync_failed",
  "receipt_shared",
  "flow_completed",
  "flow_abandoned",
  "notification_sent",
  "notification_failed",
  "customer_onboarded",
  "payment_initiated",
  "payment_succeeded",
  "payment_failed",
] as const;
export type ProductEvent = (typeof PRODUCT_EVENTS)[number];

/** Property values: booleans, small integers (counts, durations in ms, tap counts) or short enum-like tokens. */
type Prop = boolean | number | string;
const TOKEN = /^[a-z0-9_]{1,32}$/;
/** Allowed property names. Anything else (amount, phone, name…) is dropped. */
const KEYS = new Set([
  "flow",
  "ms",
  "taps",
  "channel",
  "source",
  "over_limit",
  "reason",
  "replacement",
  "operations",
  "rejected",
  "template",
  "attempts",
  "code",
  "similar_confirmed",
  "with_notes",
  "replayed",
]);

export function sanitizeProps(props: Record<string, unknown> = {}): Record<string, Prop> {
  const out: Record<string, Prop> = {};
  for (const [k, v] of Object.entries(props).slice(0, 8)) {
    if (!KEYS.has(k)) continue;
    if (typeof v === "boolean") out[k] = v;
    else if (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= 86_400_000) out[k] = v;
    else if (typeof v === "string" && TOKEN.test(v)) out[k] = v;
  }
  return out;
}

/** Call outside database transactions: a failed insert inside one would abort it. */
export async function track(
  db: Executor,
  name: ProductEvent,
  who: { shop?: { id: string }; role?: string } | null,
  props?: Record<string, unknown>,
): Promise<void> {
  try {
    await db.insert(productEvents).values({ name, shopId: who?.shop?.id ?? null, role: who?.role ?? null, props: sanitizeProps(props) });
  } catch (e) {
    log.warn("analytics.track_failed", { name, error: e instanceof Error ? e.message : String(e) });
  }
}
