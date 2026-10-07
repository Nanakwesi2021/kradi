import type { ErrorCode } from "@/lib/errors";
import { SYNC_PROTOCOL, type SyncKind } from "@/lib/sync-protocol";

/**
 * Offline operation model (Phase 6 §8–9). Plain data and pure functions so
 * the engine, the IndexedDB store and the UI share one definition and the
 * rules can be tested without a browser.
 *
 * The device never computes an authoritative balance from these records.
 * `display` is what the merchant saw when recording; `result` is what the
 * server answered.
 */

export type OpKind = SyncKind;

/**
 * queued     saved on this device, will be sent automatically
 * syncing    in a request right now (a crash leaves it here; the next run resends it, same key)
 * synced     confirmed by the server: posted in the ledger / customer created
 * failed     the server kept failing (retry budget used); kept, sent again only on request
 * conflict   refused by a current business rule or authorization; needs the merchant
 * cancelled  the merchant removed it before it was ever posted; kept for the record
 */
export type OpState = "queued" | "syncing" | "synced" | "failed" | "conflict" | "cancelled";

/** Local-only reasons (never from the server). */
export type LocalCode = "DEPENDENCY_CANCELLED" | "DEPENDENCY_MISSING" | "UNCONFIRMED_OWNER";

export interface OpResult {
  accountId?: string;
  transactionId?: string;
  reference?: string;
  cashSaleId?: string;
  saleId?: string;
  balanceAfterMinor?: number;
}

export interface SyncOp {
  /** UUID; the idempotency key the server deduplicates on. Never changes. */
  operationId: string;
  /** Human reference shown to the merchant and support: OP-<DEVICE>-000001. */
  displayId: string;
  /** Device-wide creation order. */
  seq: number;
  /** `${userId}:${shopId}` — only that user in that shop sees or sends it. */
  owner: string;
  deviceId: string;
  kind: OpKind;
  /** Lower is sent first (Phase 6 §17). */
  priority: number;
  /** operationId of the offline customer creation this operation needs. */
  dependsOn?: string;
  accountId?: string;
  transactionId?: string;
  body: { operationId: string } & Record<string, unknown>;
  display: { customerName?: string; lastKnownBalanceMinor?: number; amountMinor?: number; phoneEnd?: string; reference?: string };
  createdAt: string;
  state: OpState;
  /** Server-side failures counted against the retry budget. */
  attempts: number;
  /** Requests that never got an answer (offline, timeout). Not counted against the budget. */
  networkAttempts: number;
  nextAttemptAt?: number;
  lastAttemptAt?: string;
  error?: { code: ErrorCode | LocalCode; details?: Record<string, unknown> };
  result?: OpResult;
  syncedAt?: string;
  /** For a createCustomer resolved by choosing an existing customer. */
  resolvedWith?: { accountId: string };
  protocol: number;
}

/** Phase 6 §17. Session validity is checked by the request itself before any operation. */
export const PRIORITY: Record<OpKind, number> = {
  createCustomer: 1,
  credit: 2,
  payment: 2,
  cashSale: 2,
  reversal: 2,
  sale: 2,
};

export const MAX_SERVER_ATTEMPTS = 5;
export const BACKOFF_BASE_MS = 2_000;
export const BACKOFF_CAP_MS = 5 * 60_000;
/** Synced operations stay visible this long (to show the server reference), then are purged. */
export const SYNCED_RETENTION_MS = 24 * 3_600_000;
export const CANCELLED_RETENTION_MS = 7 * 24 * 3_600_000;
/**
 * Offline policy (Phase 6 §38): new money operations may be recorded offline
 * only within this long after the server last confirmed the session.
 * Whatever is recorded is still checked against current authorization at sync.
 */
export const OFFLINE_GRACE_MS = 72 * 3_600_000;

export const ownerKey = (o: { userId: string; shopId: string }) => `${o.userId}:${o.shopId}`;
/** The shop of an owner key (Phase 13: sent with every sync request), or null for the legacy owner. */
export const shopOf = (owner: string): string | null => {
  const s = owner.split(":")[1];
  return s && /^[0-9a-f-]{36}$/i.test(s) ? s : null;
};
/** Records migrated from local schema v1, which did not record who made them. */
export const LEGACY_OWNER = "legacy";

export function displayIdFor(deviceId: string, seq: number): string {
  return `OP-${deviceId.slice(0, 6).toUpperCase()}-${String(seq).padStart(6, "0")}`;
}

/** Exponential backoff with jitter: 1–2 s, 2–4 s, 4–8 s … capped at 2.5–5 min. */
export function backoffMs(attempt: number, random: () => number = Math.random): number {
  const ceiling = Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** Math.max(0, attempt - 1));
  return Math.round(ceiling / 2 + (ceiling / 2) * random());
}

export const isWaiting = (o: SyncOp) => o.state === "queued" || o.state === "syncing";
export const needsAttention = (o: SyncOp) => o.state === "conflict" || o.state === "failed";

/**
 * What the merchant should understand from a state (Phase 6 §27).
 * local_only    saved here, never reached the server
 * pending_sync  being sent / will be sent
 * posted        confirmed by the server
 * failed        could not be sent after several tries
 * conflict      refused by a current rule: decide
 * cancelled     removed before posting
 * (reversed is a server state: shown from the ledger, not from the queue)
 */
export type DisplayStatus = "local_only" | "pending_sync" | "posted" | "failed" | "conflict" | "cancelled";
export function displayStatus(o: SyncOp): DisplayStatus {
  if (o.state === "synced") return "posted";
  if (o.state === "conflict") return "conflict";
  if (o.state === "failed") return "failed";
  if (o.state === "cancelled") return "cancelled";
  if (o.state === "syncing" || o.attempts + o.networkAttempts > 0) return "pending_sync";
  return "local_only";
}

/** Signed effect on the customer's balance if the server accepts it (display only). */
export function pendingEffect(o: SyncOp): number {
  const amount = typeof o.body.amountMinor === "number" ? o.body.amountMinor : 0;
  if (o.kind === "credit") return amount;
  if (o.kind === "payment") return -amount;
  if (o.kind === "sale") {
    const credit = (o.body.tender as { creditMinor?: unknown } | undefined)?.creditMinor;
    return typeof credit === "number" ? credit : 0;
  }
  return 0;
}

/**
 * Phase 6 §29: confirmed (server) balance, the operations still waiting for
 * this account, and the estimate if they are all accepted. The estimate is
 * never presented as a balance.
 */
export function balanceView(confirmedMinor: number, ops: SyncOp[], accountId: string) {
  const mine = ops.filter((o) => isWaiting(o) && (o.accountId === accountId || o.result?.accountId === accountId));
  const pendingMinor = mine.reduce((s, o) => s + pendingEffect(o), 0);
  return { confirmedMinor, pendingMinor, pendingCount: mine.length, estimatedMinor: confirmedMinor + pendingMinor };
}

export const newSyncOpDefaults = { attempts: 0, networkAttempts: 0, state: "queued" as const, protocol: SYNC_PROTOCOL };
