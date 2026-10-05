import { randomUUID } from "node:crypto";
import { POST as syncRoute } from "@/app/api/sync/route";
import type { ApiResult } from "@/client/api";
import { MemoryLock, MemoryStore, runSync, type EngineDeps, type SyncLock, type SyncRequestBody, type Transport, type TransportResult, type WireResult } from "@/client/offline/engine";
import { newSyncOpDefaults, ownerKey, PRIORITY, displayIdFor, type OpKind, type SyncOp } from "@/client/offline/model";
import { toTransportResult } from "@/client/offline/transport";
import type { MerchantContext } from "@/server/auth/context";
import { call } from "../helpers";

/**
 * The real POST /api/sync handler (session, membership, validation, domain
 * services, PGlite) behind the engine's Transport interface, with chaos hooks.
 */
export interface Chaos {
  /** The request never reaches the server. */
  dropBefore?: boolean;
  /** The server processes it, then the answer is lost (client sees a timeout). */
  dropAfter?: boolean;
  /** The request is delivered twice at the same time (proxy retry, double tap). */
  duplicate?: boolean;
  /** Override the sync protocol the device announces. */
  protocol?: number;
}

export function serverTransport(cookie: () => string, chaos: () => Chaos = () => ({})) {
  const sent: SyncRequestBody[] = [];
  const t: Transport & { sent: SyncRequestBody[] } = {
    sent,
    async send(body): Promise<TransportResult> {
      const c = chaos();
      const b = c.protocol ? { ...body, protocol: c.protocol } : body;
      sent.push(b);
      if (c.dropBefore) return { kind: "network" };
      const once = () => call(syncRoute, { body: b, cookie: cookie(), path: "/api/sync" });
      const res = c.duplicate ? (await Promise.all([once(), once()]))[0] : await once();
      if (c.dropAfter) return { kind: "timeout" };
      const env = res.json as { data?: { results: WireResult[] }; error?: { code: string; details?: Record<string, unknown> } };
      const r: ApiResult<{ results: WireResult[] }> = res.status < 300
        ? { ok: true, data: env.data! }
        : { ok: false, code: env.error!.code as never, details: env.error!.details, status: res.status, network: false };
      return toTransportResult(r);
    },
  };
  return t;
}

let seq = 0;
export function makeOp(
  ctx: MerchantContext,
  kind: OpKind,
  fields: { accountId?: string; dependsOn?: string; transactionId?: string; body: Record<string, unknown>; deviceId?: string; customerName?: string },
): SyncOp {
  const operationId = (fields.body.operationId as string | undefined) ?? randomUUID();
  const deviceId = fields.deviceId ?? "devicetest01";
  seq += 1;
  return {
    ...newSyncOpDefaults,
    operationId,
    displayId: displayIdFor(deviceId, seq),
    seq,
    owner: ownerKey({ userId: ctx.userId, shopId: ctx.shop.id }),
    deviceId,
    kind,
    priority: PRIORITY[kind],
    accountId: fields.accountId,
    dependsOn: fields.dependsOn,
    transactionId: fields.transactionId,
    body: { ...fields.body, operationId, ...(kind === "reversal" ? {} : { clientRecordedAt: new Date().toISOString(), deviceId }) },
    display: { customerName: fields.customerName },
    createdAt: new Date(Date.now() + seq).toISOString(),
  };
}

export const credit = (ctx: MerchantContext, accountId: string, amountMinor: number, extra: Partial<Parameters<typeof makeOp>[2]> = {}) =>
  makeOp(ctx, "credit", { accountId, body: { amountMinor, notify: true }, ...extra });
export const payment = (ctx: MerchantContext, accountId: string, amountMinor: number, extra: Partial<Parameters<typeof makeOp>[2]> = {}) =>
  makeOp(ctx, "payment", { accountId, body: { amountMinor, method: "cash", notify: true }, ...extra });

/** One device: its own store, lock and id. */
export function device(ctx: MerchantContext, transport: Transport, opts: { lock?: SyncLock; store?: MemoryStore; deviceId?: string } = {}) {
  const store = opts.store ?? new MemoryStore();
  const lock = opts.lock ?? new MemoryLock();
  const owner = ownerKey({ userId: ctx.userId, shopId: ctx.shop.id });
  const deps = (extra: Partial<EngineDeps> = {}): EngineDeps => ({ store, transport, lock, owner, deviceId: opts.deviceId ?? "devicetest01", ignoreBackoff: true, ...extra });
  return {
    store,
    owner,
    add: (...ops: SyncOp[]) => store.putMany(ops),
    sync: (extra?: Partial<EngineDeps>) => runSync(deps(extra)),
    ops: () => store.list(owner),
    get: async (id: string) => (await store.list(owner)).find((o) => o.operationId === id)!,
  };
}
