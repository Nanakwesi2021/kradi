"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { api, deviceId as legacyDeviceId, setApiObserver, setOfflineEventSink } from "../api";
import { toTransportResult } from "./transport";
import { useToast } from "@/components/ui/Toast";
import { useI18n } from "@/i18n/client";
import { foldName } from "@/lib/search";
import { runSync, type RunReport, type SyncRequestBody, type Transport, type WireResult } from "./engine";
import { DeviceLock, LocalDb, type CachedCustomer } from "./idb";
import { NetworkMonitor, type NetworkState } from "./network";
import { isWaiting, LEGACY_OWNER, needsAttention, newSyncOpDefaults, OFFLINE_GRACE_MS, ownerKey, PRIORITY, shopOf, type OpKind, type OpResult, type SyncOp } from "./model";

/**
 * What the merchant sees about the network and the queue (Phase 6 §5):
 * online · offline · reconnecting · degraded (slow) · syncing · sync_error
 * (something needs attention, or sending is blocked by the session/version).
 */
export type Indicator = NetworkState | "syncing" | "sync_error";

export interface NewOperation {
  kind: OpKind;
  operationId: string;
  accountId?: string;
  dependsOn?: string;
  transactionId?: string;
  body: { operationId: string } & Record<string, unknown>;
  display: SyncOp["display"];
}

interface SyncState {
  /** false until the persisted queue has been read */
  loaded: boolean;
  /** false when this browser cannot store anything (some private modes): online only */
  storage: boolean;
  network: NetworkState;
  indicator: Indicator;
  /** this user's operations in this shop, oldest first (+ unconfirmed v1 records) */
  ops: SyncOp[];
  /** queued + syncing: will be sent without any action */
  pendingCount: number;
  /** conflict + failed: needs the merchant */
  attentionCount: number;
  syncing: boolean;
  lastSyncAt: string | null;
  /** sending is paused until the user signs in again / updates the app */
  blocked: "auth" | "version" | null;
  enqueue: (op: NewOperation) => Promise<SyncOp | null>;
  flush: (opts?: { force?: boolean }) => Promise<RunReport | null>;
  retry: (operationId: string, patch?: Record<string, unknown>) => Promise<void>;
  cancel: (operationId: string) => Promise<void>;
  claimLegacy: (operationId: string) => Promise<void>;
  useExistingCustomer: (createOperationId: string, accountId: string) => Promise<void>;
  markSynced: (operationId: string, result: OpResult) => Promise<void>;
  reportNetworkFailure: () => void;
  cacheCustomers: (items: Omit<CachedCustomer, "fetchedAt" | "nameSearch">[]) => void;
  searchCachedCustomers: (q: string) => Promise<CachedCustomer[]>;
  /** Before sign-out (§40): forget this user's read snapshots; keep their unsent operations, owner-scoped. */
  prepareLogout: () => Promise<void>;
}

const Ctx = createContext<SyncState | null>(null);
const PROBE_MS = 10_000;
const OFFLINE_DEBOUNCE_MS = 3_000;
const CHANNEL = "kredi-sync";

/** POST /api/sync through the one API client, mapped to engine outcomes. */
const browserTransport: Transport = {
  send: async (body: SyncRequestBody) => toTransportResult(await api<{ results: WireResult[] }>("/api/sync", { body, timeoutMs: 30_000, authRedirect: false })),
};

/**
 * Phase 7 §32: an operation this device holds as refused or failed may have
 * been applied since (an operator retried it after the merchant was
 * reactivated). Ask the server and mark those confirmed, with the server's ids.
 */
async function catchUp(db: LocalDb, owner: string) {
  const stuck = (await db.list(owner)).filter((o) => o.state === "conflict" || o.state === "failed");
  if (!stuck.length) return;
  const r = await api<{ items: { operationId: string; status: string; result: OpResult | null }[] }>("/api/sync/status", {
    body: { operationIds: stuck.slice(0, 200).map((o) => o.operationId), ...(shopOf(owner) ? { shopId: shopOf(owner) } : {}) },
    timeoutMs: 10_000,
    authRedirect: false,
  });
  if (!r.ok) return;
  const applied = new Map(r.data.items.filter((i) => i.status === "applied").map((i) => [i.operationId, i.result ?? {}]));
  const now = new Date().toISOString();
  await db.putMany(stuck.filter((o) => applied.has(o.operationId)).map((o) => ({ ...o, state: "synced" as const, error: undefined, result: applied.get(o.operationId)!, syncedAt: now })));
}

/**
 * Connectivity + the device's operation queue + the sync engine, for one
 * signed-in user in one shop. Nothing is silently dropped: refusals stay in
 * the sync screen until the merchant decides.
 */
export function SyncProvider({ owner: ownerIds, children }: { owner: { userId: string; shopId: string }; children: ReactNode }) {
  const owner = ownerKey(ownerIds);
  const toast = useToast();
  const { t } = useI18n();
  const router = useRouter();

  const local = useRef<LocalDb | null>(null);
  const lock = useRef<DeviceLock | null>(null);
  const device = useRef<string>("");
  const monitor = useRef<NetworkMonitor | null>(null);
  const channel = useRef<BroadcastChannel | null>(null);
  const running = useRef<Promise<RunReport | null> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [loaded, setLoaded] = useState(false);
  const [storage, setStorage] = useState(true);
  const [ops, setOps] = useState<SyncOp[]>([]);
  const [network, setNetwork] = useState<NetworkState>("online");
  const [shownNetwork, setShownNetwork] = useState<NetworkState>("online");
  const [syncing, setSyncing] = useState(false);
  const [lastSyncAt, setLastSyncAt] = useState<string | null>(null);
  const [blocked, setBlocked] = useState<"auth" | "version" | null>(null);

  const observe = useCallback((e: Parameters<NetworkMonitor["apply"]>[0]) => {
    if (!monitor.current) return;
    setNetwork(monitor.current.apply(e));
  }, []);

  // Records from local schema v1 have no owner. One is shown only after the
  // server confirms its customer belongs to the signed-in shop (a 404 for any
  // other shop), so a shared phone never shows one merchant's customers to
  // another (§40). Unverified records stay stored, untouched.
  const legacyVerdict = useRef(new Map<string, boolean>());
  const visibleLegacy = useCallback(async (rows: SyncOp[]) => {
    const out: SyncOp[] = [];
    for (const o of rows) {
      if (o.state !== "conflict") continue; // a v1 record already confirmed by the server needs nothing
      let ok = legacyVerdict.current.get(o.operationId);
      if (ok === undefined && o.accountId) {
        const r = await api(`/api/accounts/${o.accountId}`, { timeoutMs: 5_000, authRedirect: false });
        if (r.ok || !r.network) legacyVerdict.current.set(o.operationId, (ok = r.ok));
      }
      if (ok) out.push(o);
    }
    return out;
  }, []);

  const reload = useCallback(async () => {
    const db = local.current;
    if (!db) return;
    const [mine, legacy] = await Promise.all([db.list(owner), db.list(LEGACY_OWNER)]);
    const shown = legacy.length ? await visibleLegacy(legacy) : [];
    setOps([...shown, ...mine].sort((a, b) => a.seq - b.seq));
  }, [owner, visibleLegacy]);

  const changed = useCallback(async () => {
    await reload();
    channel.current?.postMessage({ owner });
  }, [owner, reload]);

  const flushAnalytics = useCallback(async () => {
    const db = local.current;
    if (!db) return;
    const events = await db.takeEvents(owner);
    for (const e of events) {
      const r = await api("/api/events", { body: { name: e.name, props: e.props }, timeoutMs: 5_000 });
      if (!r.ok && r.network) return; // try later; financial sync is never waiting on this
      await db.deleteEvents([e.key]);
    }
  }, [owner]);

  const flush = useCallback(
    async (opts: { force?: boolean } = {}): Promise<RunReport | null> => {
      const db = local.current;
      if (!db || !lock.current) return null;
      if (running.current) return running.current; // one runner per tab; the lock covers other tabs
      const run = (async () => {
        setSyncing(true);
        try {
          await catchUp(db, owner);
          const report = await runSync({ store: db, transport: browserTransport, lock: lock.current!, owner, deviceId: device.current, ignoreBackoff: opts.force });
          if (report.status === "busy") return report;
          if (report.reason === "auth" || report.reason === "version") setBlocked(report.reason);
          // Phase 13: the session now works in another shop (switched in another tab). This queue stays
          // with its own shop; reload so the page shows the session's shop and its queue.
          else if (report.reason === "context") router.refresh();
          else if (report.requests > 0 && report.reason !== "network" && report.reason !== "timeout") setBlocked(null);
          if (report.requests > 0 && !report.reason) {
            const now = Date.now();
            setLastSyncAt(new Date(now).toISOString());
            await db.setSessionVerifiedAt(owner, now);
          }
          if (report.synced > 0) {
            for (const o of await db.list(owner)) {
              if (o.state === "synced" && o.result?.accountId) await db.updateCachedBalance(owner, o.result.accountId, o.result.balanceAfterMinor);
            }
            toast(report.synced === 1 ? t("offline.sentToastOne") : t("offline.sentToast", { n: report.synced }));
            router.refresh();
          }
          if (report.conflicts > 0 || report.failed > 0) toast(t("offline.attentionToast"), "error");
          if (!report.reason) void flushAnalytics();
          return report;
        } finally {
          setSyncing(false);
          running.current = null;
          await changed();
        }
      })();
      running.current = run;
      return run;
    },
    [owner, changed, flushAnalytics, router, t, toast],
  );

  const flushRef = useRef(flush);
  useEffect(() => {
    flushRef.current = flush;
  }, [flush]);

  // Open the local database once per owner, read the persisted queue, wire observers.
  useEffect(() => {
    let gone = false;
    monitor.current = new NetworkMonitor(navigator.onLine);
    setNetwork(monitor.current.state);
    setApiObserver((o) => observe(o));
    void (async () => {
      try {
        const db = await LocalDb.open();
        if (gone) return db.close();
        local.current = db;
        device.current = await db.deviceId(legacyDeviceId());
        lock.current = new DeviceLock(db, owner);
        await db.setCurrentOwner(owner);
        await db.setSessionVerifiedAt(owner, Date.now()); // this page was just served to a valid session
        await db.purge(owner);
        setOfflineEventSink((name, props) => void db.addEvent(owner, name, props));
        await reload();
      } catch {
        setStorage(false);
      } finally {
        if (!gone) setLoaded(true);
      }
      void flushRef.current({ force: true });
    })();
    if (typeof BroadcastChannel !== "undefined") {
      channel.current = new BroadcastChannel(CHANNEL);
      channel.current.onmessage = (e: MessageEvent<{ owner: string }>) => {
        if (e.data?.owner === owner) void reload();
      };
    }
    const up = () => {
      observe({ type: "browser_online" });
      void flushRef.current({ force: true });
    };
    const down = () => observe({ type: "browser_offline" });
    // Fallback for background sync (§47): sync whenever the app becomes active.
    const visible = () => {
      if (document.visibilityState === "visible") void flushRef.current();
    };
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    document.addEventListener("visibilitychange", visible);
    return () => {
      gone = true;
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
      document.removeEventListener("visibilitychange", visible);
      setApiObserver(null);
      setOfflineEventSink(null);
      channel.current?.close();
      local.current?.close();
      local.current = null;
    };
  }, [owner, observe, reload]);

  // Retry schedule: the earliest operation whose backoff has elapsed.
  useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    const next = ops.filter((o) => o.owner === owner && o.state === "queued").reduce<number | null>((m, o) => Math.min(m ?? Infinity, o.nextAttemptAt ?? 0), null);
    if (next === null || blocked) return;
    timer.current = setTimeout(() => void flushRef.current(), Math.max(1_000, next - Date.now()));
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [ops, owner, blocked]);

  // While not online: probe the API itself (the browser flag is only a hint, §4).
  useEffect(() => {
    if (network === "online") return;
    const probe = setInterval(async () => {
      if (!navigator.onLine) return;
      const started = Date.now();
      const r = await api("/api/health", { timeoutMs: 5_000 });
      observe(r.ok ? { type: "probe_ok", ms: Date.now() - started } : { type: "probe_failed" });
      if (r.ok) void flushRef.current({ force: true });
    }, PROBE_MS);
    return () => clearInterval(probe);
  }, [network, observe]);

  // "Offline" is shown only after 3 s, so a short drop never flashes.
  useEffect(() => {
    if (network !== "offline") {
      setShownNetwork(network); // eslint-disable-line react-hooks/set-state-in-effect -- mirrors connectivity
      return;
    }
    const d = setTimeout(() => setShownNetwork("offline"), OFFLINE_DEBOUNCE_MS);
    return () => clearTimeout(d);
  }, [network]);

  const mutate = useCallback(
    async (operationId: string, fn: (o: SyncOp) => SyncOp | null) => {
      const db = local.current;
      if (!db) return;
      const o = await db.get(operationId);
      if (!o || (o.owner !== owner && o.owner !== LEGACY_OWNER)) return;
      const next = fn(o);
      if (next) await db.putMany([next]);
      await changed();
    },
    [owner, changed],
  );

  const mine = ops.filter((o) => o.owner === owner);
  const pendingCount = mine.filter(isWaiting).length;
  const attentionCount = ops.filter(needsAttention).length;
  const indicator: Indicator =
    shownNetwork === "offline" ? "offline" : syncing ? "syncing" : attentionCount > 0 || blocked ? "sync_error" : shownNetwork;

  const value = useMemo<SyncState>(
    () => ({
      loaded,
      storage,
      network: shownNetwork,
      indicator,
      ops,
      pendingCount,
      attentionCount,
      syncing,
      lastSyncAt,
      blocked,
      enqueue: async (n) => {
        const db = local.current;
        if (!db) return null;
        const verified = (await db.sessionVerifiedAt(owner)) ?? 0;
        if (Date.now() - verified >= OFFLINE_GRACE_MS) return null;
        const op = await db.add({
          ...newSyncOpDefaults,
          operationId: n.operationId,
          owner,
          deviceId: device.current,
          kind: n.kind,
          priority: PRIORITY[n.kind],
          dependsOn: n.dependsOn,
          accountId: n.accountId,
          transactionId: n.transactionId,
          body: { ...n.body, deviceId: device.current, ...(n.kind === "reversal" ? {} : { clientRecordedAt: (n.body.clientRecordedAt as string | undefined) ?? new Date().toISOString() }) },
          display: n.display,
          createdAt: new Date().toISOString(),
        });
        await changed();
        return op;
      },
      flush,
      retry: (id, patch) =>
        mutate(id, (o) =>
          o.state === "conflict" || o.state === "failed"
            ? { ...o, state: "queued", attempts: 0, error: undefined, nextAttemptAt: undefined, body: { ...o.body, ...patch } }
            : null,
        ).then(() => void flush({ force: true })),
      cancel: (id) => mutate(id, (o) => (o.state === "synced" || o.state === "syncing" ? null : { ...o, state: "cancelled", lastAttemptAt: new Date().toISOString() })),
      claimLegacy: (id) =>
        mutate(id, (o) => (o.owner === LEGACY_OWNER && o.state === "conflict" ? { ...o, owner, state: "queued", error: undefined } : null)).then(() => void flush({ force: true })),
      useExistingCustomer: async (createId, accountId) => {
        const db = local.current;
        if (!db) return;
        // The merchant chose the existing customer: this creation is closed and
        // every operation waiting for it now targets that customer (§24).
        const all = await db.list(owner);
        const create = all.find((o) => o.operationId === createId && o.kind === "createCustomer");
        if (!create) return;
        const now = new Date().toISOString();
        await db.putMany([
          { ...create, state: "cancelled", resolvedWith: { accountId }, lastAttemptAt: now },
          ...all.filter((o) => o.dependsOn === createId && !o.accountId).map((o) => ({ ...o, accountId, state: o.state === "conflict" ? ("queued" as const) : o.state, error: undefined })),
        ]);
        await changed();
        void flush({ force: true });
      },
      markSynced: (id, result) => mutate(id, (o) => ({ ...o, state: "synced", error: undefined, result, syncedAt: new Date().toISOString() })),
      reportNetworkFailure: () => observe({ type: "network_error" }),
      cacheCustomers: (items) => {
        void local.current?.cacheCustomers(owner, items.map((c) => ({ ...c, nameSearch: foldName(c.name) })));
      },
      searchCachedCustomers: async (q) => {
        const all = (await local.current?.cachedCustomers(owner)) ?? [];
        const f = foldName(q);
        return all.filter((c) => c.nameSearch.includes(f)).slice(0, 20);
      },
      prepareLogout: async () => {
        const db = local.current;
        if (!db) return;
        await db.clearCache(owner);
        await db.setCurrentOwner(null);
      },
    }),
    [loaded, storage, shownNetwork, indicator, ops, pendingCount, attentionCount, syncing, lastSyncAt, blocked, owner, changed, flush, mutate, observe],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSync(): SyncState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useSync outside SyncProvider");
  return v;
}
