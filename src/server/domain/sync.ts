import "server-only";
import { requireFlag } from "../admin/flags";
import { createHash } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { z } from "zod";
import type { schemas } from "@/lib/validation";
import type { ErrorCode } from "@/lib/errors";
import { MIN_SYNC_PROTOCOL, SYNC_PROTOCOL, type SyncKind } from "@/lib/sync-protocol";
import type { Db } from "../db/client";
import { staffMembers, syncDevices, syncOperations as syncOps } from "../db/schema";
import { writeAudit } from "./audit";
import { AppError } from "../errors";
import { log } from "../log";
import type { MerchantContext } from "../auth/context";
import { postCredit, recordCashSale, recordPayment, reverseTransaction, type LedgerResult } from "./ledger";
import { checkout } from "../commerce/sales";
import { createCustomer, findByOperationId } from "./customers";
import { track } from "./analytics";

type SyncRequest = z.infer<typeof schemas.sync>;
type Operation = SyncRequest["operations"][number];

/** Server ids an operation produced. Never a balance the device could treat as its own truth. */
export interface SyncRef {
  accountId?: string;
  transactionId?: string;
  reference?: string;
  cashSaleId?: string;
  /** Phase 20: the POS sale an offline `sale` operation produced. */
  saleId?: string;
  /** Authoritative balance right after this posting (display only, from the ledger). */
  balanceAfterMinor?: number;
}

export type SyncResult =
  | { operationId: string; status: "applied" | "replayed"; ref: SyncRef; result: unknown }
  | { operationId: string; status: "rejected"; code: ErrorCode; details?: Record<string, unknown> }
  /** Unexpected server failure for this operation only: transient, the device retries it. */
  | { operationId: string; status: "error"; code: "INTERNAL" };

function opIdOf(op: Operation): string {
  return op.body.operationId;
}

function withoutClientMeta<T extends Record<string, unknown>>(b: T): Omit<T, "clientRecordedAt" | "deviceId"> {
  const copy: Record<string, unknown> = { ...b };
  delete copy.clientRecordedAt;
  delete copy.deviceId;
  return copy as Omit<T, "clientRecordedAt" | "deviceId">;
}

/** Device time and device id, when the operation carries them (a reversal does not). */
function clientMeta(op: Operation): { clientRecordedAt?: string; deviceId?: string } {
  const b = op.body as { clientRecordedAt?: string; deviceId?: string };
  return { clientRecordedAt: b.clientRecordedAt, deviceId: b.deviceId };
}

/**
 * Fingerprint of what the operation asks for. Device time and device id are
 * excluded: a retry of the same operation may carry a later clientRecordedAt.
 */
export function payloadHash(op: Operation): string {
  const body = withoutClientMeta(op.body as Record<string, unknown>);
  const target = "accountId" in op ? { accountId: op.accountId ?? null, accountRef: op.accountRef ?? null } : "transactionId" in op ? { transactionId: op.transactionId } : {};
  const canonical = JSON.stringify({ kind: op.kind, ...target, body: Object.fromEntries(Object.entries(body).sort(([a], [b]) => a.localeCompare(b))) });
  return createHash("sha256").update(canonical).digest("hex");
}

function ledgerRef(r: LedgerResult): SyncRef {
  return { accountId: r.account.id, transactionId: r.transaction.id, reference: r.transaction.reference, balanceAfterMinor: r.transaction.balanceAfterMinor };
}

async function resolveAccount(db: Db, ctx: MerchantContext, op: Extract<Operation, { kind: "credit" | "payment" | "sale" }>): Promise<string> {
  if (op.accountId) return op.accountId;
  const created = await findByOperationId(db, ctx, op.accountRef!);
  // The customer this operation depends on has not been created (yet): the
  // device keeps the operation until that creation is resolved.
  if (!created) throw new AppError("NOT_FOUND", { reason: "dependency", dependsOn: op.accountRef });
  return created.id;
}

async function apply(db: Db, ctx: MerchantContext, op: Operation): Promise<{ replayed: boolean; ref: SyncRef; result: unknown }> {
  switch (op.kind) {
    case "createCustomer": {
      await requireFlag(db, "offline_customer_creation", ctx.shop.id);
      const c = await createCustomer(db, ctx, withoutClientMeta(op.body));
      return { replayed: Boolean(c.replayed), ref: { accountId: c.id }, result: c };
    }
    case "credit": {
      const accountId = await resolveAccount(db, ctx, op);
      // The owner over-limit override is never applied from an offline queue:
      // the current limit decides, and a refusal goes back to the merchant.
      const r = await postCredit(db, ctx, accountId, { ...op.body, overrideLimit: false, overrideReason: undefined }, "offline_sync");
      return { replayed: r.replayed, ref: ledgerRef(r), result: r };
    }
    case "payment": {
      const accountId = await resolveAccount(db, ctx, op);
      const r = await recordPayment(db, ctx, accountId, op.body, "offline_sync");
      return { replayed: r.replayed, ref: ledgerRef(r), result: r };
    }
    case "cashSale": {
      const r = await recordCashSale(db, ctx, op.body);
      return { replayed: r.replayed, ref: { cashSaleId: r.id }, result: r };
    }
    case "reversal": {
      const r = await reverseTransaction(db, ctx, op.transactionId, op.body, "offline_sync");
      return { replayed: r.replayed, ref: ledgerRef(r), result: r };
    }
    case "sale": {
      // An offline sale goes through the same checkout as online (financial services, stock, idempotency).
      // The over-limit override is never applied from a queue (as for credit); a refusal returns to the merchant.
      const accountId = op.accountId || op.accountRef ? await resolveAccount(db, ctx, op) : undefined;
      const r = await checkout(db, ctx, { ...op.body, accountId, tender: { ...op.body.tender } }, "offline_sync");
      const credit = r.tenders.find((t) => t.method === "credit");
      return { replayed: r.replayed, ref: { saleId: r.id, accountId, transactionId: credit?.ledgerTransactionId ?? undefined, balanceAfterMinor: ("balanceAfterMinor" in r && typeof r.balanceAfterMinor === "number" ? r.balanceAfterMinor : undefined) }, result: { id: r.id, receiptNumber: r.receiptNumber, totalMinor: r.totalMinor, status: r.status } };
    }
  }
}

async function recordOperation(
  db: Db,
  ctx: MerchantContext,
  req: SyncRequest,
  op: Operation,
  hash: string,
  outcome: { status: "applied" | "rejected"; errorCode?: string; ref?: SyncRef },
) {
  const meta = clientMeta(op);
  const clientTime = meta.clientRecordedAt ? new Date(meta.clientRecordedAt) : null;
  await db
    .insert(syncOps)
    .values({
      shopId: ctx.shop.id,
      userId: ctx.userId,
      deviceId: req.deviceId ?? meta.deviceId ?? null,
      operationId: opIdOf(op),
      kind: op.kind,
      payloadHash: hash,
      status: outcome.status,
      errorCode: outcome.errorCode ?? null,
      result: outcome.ref ? { accountId: outcome.ref.accountId, transactionId: outcome.ref.transactionId, reference: outcome.ref.reference, cashSaleId: outcome.ref.cashSaleId, saleId: outcome.ref.saleId } : null,
      protocolVersion: req.protocol ?? 1,
      clientRecordedAt: clientTime,
      // Kept only while refused, so an operator can retry it (Phase 7 §32); dropped once applied.
      payload: outcome.status === "rejected" ? (op as unknown as Record<string, unknown>) : null,
    })
    .onConflictDoUpdate({
      target: [syncOps.shopId, syncOps.operationId],
      set: {
        // An applied operation stays applied; a rejected one may be applied on a later retry.
        status: sql`case when ${syncOps.status} = 'applied' then 'applied' else excluded.status end`,
        errorCode: sql`case when ${syncOps.status} = 'applied' then null else excluded.error_code end`,
        result: sql`coalesce(${syncOps.result}, excluded.result)`,
        payloadHash: sql`case when ${syncOps.status} = 'applied' then ${syncOps.payloadHash} else excluded.payload_hash end`,
        lastReceivedAt: sql`now()`,
        receiveCount: sql`${syncOps.receiveCount} + 1`,
        payload: sql`case when ${syncOps.status} = 'applied' or excluded.status = 'applied' then null else excluded.payload end`,
      },
    });
}

/**
 * Device catch-up (Phase 7 §32): the device asks what became of operations
 * it holds as refused or failed — e.g. one an operator retried after the
 * merchant was reactivated. Only this shop's operations, only their result.
 */
export async function syncStatus(db: Db, ctx: MerchantContext, operationIds: string[], shopId?: string) {
  await requireSyncShop(db, ctx, { shopId });
  if (!operationIds.length) return { items: [] };
  const rows = await db
    .select({ operationId: syncOps.operationId, status: syncOps.status, errorCode: syncOps.errorCode, result: syncOps.result })
    .from(syncOps)
    .where(and(eq(syncOps.shopId, ctx.shop.id), inArray(syncOps.operationId, operationIds)));
  return { items: rows };
}

async function touchDevice(db: Db, ctx: MerchantContext, req: SyncRequest) {
  if (!req.deviceId) return;
  const values = {
    deviceId: req.deviceId,
    shopId: ctx.shop.id,
    userId: ctx.userId,
    appVersion: req.appVersion ?? null,
    protocolVersion: req.protocol ?? 1,
    localSchemaVersion: req.localSchemaVersion ?? null,
    queueSize: req.queue?.size ?? 0,
    oldestPendingAt: req.queue?.oldestCreatedAt ? new Date(req.queue.oldestCreatedAt) : null,
  };
  await db
    .insert(syncDevices)
    .values({ ...values, syncRequests: 1, lastSyncAt: new Date() })
    .onConflictDoUpdate({
      target: [syncDevices.deviceId, syncDevices.userId, syncDevices.shopId],
      set: { ...values, syncRequests: sql`${syncDevices.syncRequests} + 1`, lastSeenAt: sql`now()`, lastSyncAt: sql`now()` },
    });
}

/**
 * Applies operations recorded offline, in the order received, through the
 * same domain services as online requests (Phase 6 §15). The server stays the
 * authority: current session, current role, current limits and current
 * balances decide. Each operation is idempotent on its operation id, so a
 * retried or duplicated request never posts twice (§19). A business refusal
 * is returned per operation and never dropped: the device keeps it for the
 * merchant (§21). The same id with another payload is refused (§14).
 */
/**
 * Shop context of a sync request (Phase 13 §35–§38). Operations are applied
 * only in the shop they were recorded in: the device names it (`shopId`, the
 * owner of its queue) and it must be the session's current shop. A person
 * with several shops must send it; a single-shop person may omit it (older
 * app versions). A revoked device is refused before anything is applied.
 * In every case the operations stay queued on the device.
 */
export async function requireSyncShop(db: Db, ctx: MerchantContext, req: { shopId?: string; deviceId?: string }) {
  if (req.shopId && req.shopId !== ctx.shop.id) {
    await writeAudit(db, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "sync.shop_mismatch", entityType: "sync_device", entityId: req.deviceId ?? null, requestId: ctx.requestId, metadata: { declaredShopId: req.shopId } });
    throw new AppError("FORBIDDEN", { reason: "shop_context" });
  }
  if (!req.shopId) {
    const [m] = await db.select({ n: sql<number>`count(*)::int` }).from(staffMembers).where(and(eq(staffMembers.userId, ctx.userId), eq(staffMembers.status, "active")));
    if ((m?.n ?? 0) > 1) throw new AppError("FORBIDDEN", { reason: "shop_context" });
  }
  if (req.deviceId) {
    const [d] = await db.select({ status: syncDevices.status }).from(syncDevices).where(and(eq(syncDevices.deviceId, req.deviceId), eq(syncDevices.userId, ctx.userId), eq(syncDevices.shopId, ctx.shop.id)));
    if (d?.status === "revoked") throw new AppError("FORBIDDEN", { reason: "device_revoked" });
  }
}

export async function syncOperations(db: Db, ctx: MerchantContext, req: SyncRequest) {
  const protocol = req.protocol ?? 1;
  await requireSyncShop(db, ctx, req);
  await touchDevice(db, ctx, req); // also for a refused version: operations must see outdated devices
  if (protocol < MIN_SYNC_PROTOCOL || protocol > SYNC_PROTOCOL) {
    log.warn("sync.version_mismatch", { shopId: ctx.shop.id, protocol, appVersion: req.appVersion });
    throw new AppError("VERSION_MISMATCH", { serverProtocol: SYNC_PROTOCOL, minProtocol: MIN_SYNC_PROTOCOL });
  }
  const started = Date.now();
  const results: SyncResult[] = [];
  for (const op of req.operations) {
    const operationId = opIdOf(op);
    const hash = payloadHash(op);
    const [seen] = await db
      .select({ payloadHash: syncOps.payloadHash, status: syncOps.status })
      .from(syncOps)
      .where(and(eq(syncOps.shopId, ctx.shop.id), eq(syncOps.operationId, operationId)));
    // Only an applied operation pins its payload. A refused one may come back
    // changed by the merchant's decision (e.g. "create anyway" on a similar name).
    if (seen && seen.status === "applied" && seen.payloadHash !== hash) {
      await db
        .update(syncOps)
        .set({ mismatchCount: sql`${syncOps.mismatchCount} + 1`, lastReceivedAt: sql`now()` })
        .where(and(eq(syncOps.shopId, ctx.shop.id), eq(syncOps.operationId, operationId)));
      log.warn("sync.idempotency_mismatch", { shopId: ctx.shop.id, operationId, kind: op.kind });
      results.push({ operationId, status: "rejected", code: "IDEMPOTENCY_MISMATCH" });
      continue;
    }
    try {
      const r = await apply(db, ctx, op);
      await recordOperation(db, ctx, req, op, hash, { status: "applied", ref: r.ref });
      results.push({ operationId, status: r.replayed ? "replayed" : "applied", ref: r.ref, result: r.result });
    } catch (e) {
      if (e instanceof AppError) {
        await recordOperation(db, ctx, req, op, hash, { status: "rejected", errorCode: e.code });
        results.push({ operationId, status: "rejected", code: e.code, details: e.details });
      } else {
        log.error("sync.operation_error", { shopId: ctx.shop.id, operationId, kind: op.kind as SyncKind, error: e });
        results.push({ operationId, status: "error", code: "INTERNAL" });
      }
    }
  }
  const count = (s: SyncResult["status"]) => results.filter((r) => r.status === s).length;
  log.info("sync.batch", {
    shopId: ctx.shop.id,
    deviceId: req.deviceId,
    protocol,
    operations: results.length,
    applied: count("applied"),
    replayed: count("replayed"),
    rejected: count("rejected"),
    errors: count("error"),
    queueSize: req.queue?.size,
    ms: Date.now() - started,
  });
  await track(db, count("rejected") || count("error") ? "sync_failed" : "sync_completed", ctx, { operations: results.length, rejected: count("rejected") });
  return { protocol: SYNC_PROTOCOL, serverTime: new Date().toISOString(), results };
}
