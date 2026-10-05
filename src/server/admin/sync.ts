import "server-only";
import { and, desc, eq, gt, lt, or, sql, type SQL } from "drizzle-orm";
import type { z } from "zod";
import type { schemas } from "@/lib/validation";
import type { Db } from "../db/client";
import { shops, syncDevices, syncOperations, users } from "../db/schema";
import { AppError } from "../errors";
import { loadMerchantContext, type Actor } from "../auth/context";
import { syncOperations as applySync } from "../domain/sync";
import { adminAudit, authorizeAdmin, requireAdminPermission, requireReason } from "./core";
import { ADMIN_PAGE, decodeCursor, encodeCursor } from "./util";

type Op = z.infer<typeof schemas.sync>["operations"][number];

/**
 * Sync operations view (Phase 7 §31). The server only knows what devices
 * sent: refused (conflicts) and applied operations, plus what each device
 * reports about its own queue (pending). Payloads are never editable.
 */
export async function listSyncOperations(db: Db, actor: Actor, q: { status?: string; shopId?: string; merchantId?: string; deviceId?: string; kind?: string; operationId?: string; cursor?: string | null }) {
  requireAdminPermission(actor, "sync.view");
  const conds: SQL[] = [];
  if (q.status === "applied" || q.status === "rejected") conds.push(eq(syncOperations.status, q.status));
  if (q.shopId && /^[0-9a-f-]{36}$/.test(q.shopId)) conds.push(eq(syncOperations.shopId, q.shopId));
  if (q.merchantId && /^[0-9a-f-]{36}$/.test(q.merchantId)) conds.push(eq(shops.merchantId, q.merchantId));
  if (q.deviceId) conds.push(eq(syncOperations.deviceId, q.deviceId.slice(0, 64)));
  if (q.kind) conds.push(eq(syncOperations.kind, q.kind.slice(0, 20)));
  if (q.operationId) conds.push(eq(syncOperations.operationId, q.operationId.slice(0, 64)));
  const cur = decodeCursor(q.cursor);
  if (cur) conds.push(or(lt(syncOperations.lastReceivedAt, new Date(cur.at)), and(eq(syncOperations.lastReceivedAt, new Date(cur.at)), lt(syncOperations.id, cur.id)))!);
  const rows = await db
    .select({
      id: syncOperations.id,
      operationId: syncOperations.operationId,
      kind: syncOperations.kind,
      status: syncOperations.status,
      errorCode: syncOperations.errorCode,
      deviceId: syncOperations.deviceId,
      receiveCount: syncOperations.receiveCount,
      adminRetries: syncOperations.adminRetries,
      mismatchCount: syncOperations.mismatchCount,
      clientRecordedAt: syncOperations.clientRecordedAt,
      lastReceivedAt: syncOperations.lastReceivedAt,
      retryable: sql<boolean>`${syncOperations.status} = 'rejected' and ${syncOperations.payload} is not null`,
      shopId: shops.id,
      shopName: shops.name,
      merchantId: shops.merchantId,
      userName: users.name,
    })
    .from(syncOperations)
    .innerJoin(shops, eq(shops.id, syncOperations.shopId))
    .leftJoin(users, eq(users.id, syncOperations.userId))
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(syncOperations.lastReceivedAt), desc(syncOperations.id))
    .limit(ADMIN_PAGE + 1);
  const page = rows.slice(0, ADMIN_PAGE);
  return { items: page, next: rows.length > ADMIN_PAGE ? encodeCursor(page[page.length - 1]!.lastReceivedAt, page[page.length - 1]!.id) : null };
}

/** Devices still holding work (reported), oldest first. */
export async function pendingDevices(db: Db, actor: Actor) {
  requireAdminPermission(actor, "sync.view");
  return db
    .select({
      deviceId: syncDevices.deviceId,
      shopId: syncDevices.shopId,
      shopName: shops.name,
      merchantId: shops.merchantId,
      userName: users.name,
      queueSize: syncDevices.queueSize,
      oldestPendingAt: syncDevices.oldestPendingAt,
      appVersion: syncDevices.appVersion,
      protocolVersion: syncDevices.protocolVersion,
      lastSyncAt: syncDevices.lastSyncAt,
    })
    .from(syncDevices)
    .innerJoin(shops, eq(shops.id, syncDevices.shopId))
    .leftJoin(users, eq(users.id, syncDevices.userId))
    .where(gt(syncDevices.queueSize, 0))
    .orderBy(syncDevices.oldestPendingAt)
    .limit(50);
}

/**
 * Operator retry of a refused operation (§32). The stored operation is
 * applied again exactly as received — same idempotency key, same payload,
 * no edit possible — under the CURRENT authorization of the person who
 * recorded it: if they or their shop are still not allowed, it is refused
 * again. The device learns the result through /api/sync/status.
 */
export async function retrySyncOperation(db: Db, actor: Actor, id: string, reasonRaw: string) {
  const [row] = await db.select().from(syncOperations).where(eq(syncOperations.id, id));
  const admin = await authorizeAdmin(db, actor, "sync.retry", { entityType: "sync_operation", entityId: id, shopId: row?.shopId });
  const reason = requireReason(reasonRaw);
  if (!row) throw new AppError("NOT_FOUND");
  if (row.status !== "rejected" || !row.payload) throw new AppError("CONFLICT", { reason: row.status === "applied" ? "already_applied" : "no_payload" });
  const [u] = await db.select().from(users).where(eq(users.id, row.userId));
  const ctx = u
    ? await loadMerchantContext(db, { userId: u.id, phone: u.phone, name: u.name, locale: u.locale, adminRole: null, sessionId: "", requestId: admin.requestId })
    : null;
  const attempt = row.adminRetries + 1;
  await db.update(syncOperations).set({ adminRetries: attempt }).where(eq(syncOperations.id, id));
  if (!ctx || ctx.shop.id !== row.shopId) {
    await adminAudit(db, admin, { action: "admin.sync_retried", permission: "sync.retry", entityType: "sync_operation", entityId: id, shopId: row.shopId, reason, result: "failed", metadata: { attempt, code: "ORIGINAL_USER_NOT_AUTHORIZED", operationId: row.operationId } });
    throw new AppError("FORBIDDEN", { reason: "original_user_not_authorized" });
  }
  const out = await applySync(db, ctx, { protocol: row.protocolVersion, operations: [row.payload as unknown as Op] });
  const r = out.results[0]!;
  const ok = r.status === "applied" || r.status === "replayed";
  await adminAudit(db, admin, {
    action: "admin.sync_retried",
    permission: "sync.retry",
    entityType: "sync_operation",
    entityId: id,
    shopId: row.shopId,
    reason,
    result: ok ? "success" : "failed",
    metadata: { attempt, operationId: row.operationId, outcome: r.status, code: "code" in r ? r.code : null },
  });
  return { id, attempt, outcome: r.status, ...("code" in r ? { code: r.code } : {}), ...("ref" in r ? { ref: r.ref } : {}) };
}
