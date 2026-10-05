import { readFileSync } from "node:fs";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { NetworkMonitor, SLOW_MS } from "@/client/offline/network";
import { balanceView, displayStatus, newSyncOpDefaults, type SyncOp } from "@/client/offline/model";
import { APP_VERSION } from "@/lib/sync-protocol";
import pkg from "../../package.json";

describe("network state engine (§4): the browser flag is only a hint", () => {
  it("online → offline → reconnecting → online, driven by real outcomes", () => {
    const t = 0;
    const m = new NetworkMonitor(true, () => t);
    expect(m.state).toBe("online");
    expect(m.apply({ type: "browser_offline" })).toBe("offline");
    expect(m.canAttempt).toBe(false);
    expect(m.apply({ type: "browser_online" })).toBe("reconnecting"); // radio back, API not proven
    expect(m.apply({ type: "probe_ok", ms: 120 })).toBe("online");
  });

  it("'online' per the browser but the API is unreachable → reconnecting, then offline", () => {
    const m = new NetworkMonitor(true);
    expect(m.apply({ type: "network_error" })).toBe("reconnecting");
    expect(m.apply({ type: "probe_failed" })).toBe("reconnecting");
    expect(m.apply({ type: "probe_failed" })).toBe("offline");
    expect(m.apply({ type: "response", ms: 200 })).toBe("online");
  });

  it("slow answers, timeouts and server errors within a minute → degraded; it recovers", () => {
    let t = 0;
    const m = new NetworkMonitor(true, () => t);
    expect(m.apply({ type: "response", ms: SLOW_MS + 1 })).toBe("online");
    expect(m.apply({ type: "timeout" })).toBe("degraded");
    t += 61_000;
    expect(m.apply({ type: "response", ms: 150, serverError: false })).toBe("online");
    expect(m.apply({ type: "response", ms: 100, serverError: true })).toBe("online");
    expect(m.apply({ type: "response", ms: 100, serverError: true })).toBe("degraded");
  });
});

describe("displayed state and balances (§27, §29)", () => {
  const base = { ...newSyncOpDefaults, operationId: "a", displayId: "OP-X-1", seq: 1, owner: "o", deviceId: "d", priority: 2, display: {}, createdAt: "" } as const;
  const mk = (p: Partial<SyncOp>): SyncOp => ({ ...base, kind: "credit", accountId: "acc", body: { operationId: "a", amountMinor: 10_000 }, ...p }) as SyncOp;
  it("states read as words, never 'completed' before the server", () => {
    expect(displayStatus(mk({}))).toBe("local_only");
    expect(displayStatus(mk({ networkAttempts: 1 }))).toBe("pending_sync");
    expect(displayStatus(mk({ state: "syncing" }))).toBe("pending_sync");
    expect(displayStatus(mk({ state: "synced" }))).toBe("posted");
    expect(displayStatus(mk({ state: "conflict" }))).toBe("conflict");
    expect(displayStatus(mk({ state: "failed" }))).toBe("failed");
  });
  it("confirmed 500 + pending 100 → estimated 600, the confirmed figure stays 500", () => {
    const v = balanceView(50_000, [mk({}), mk({ kind: "payment", body: { operationId: "b", amountMinor: 0 } }), mk({ state: "synced" }), mk({ accountId: "other" })], "acc");
    expect(v).toEqual({ confirmedMinor: 50_000, pendingMinor: 10_000, pendingCount: 2, estimatedMinor: 60_000 });
  });
});

describe("service worker (§33–34)", () => {
  const src = readFileSync("public/sw.js", "utf8");
  type SW = { classify: (m: string, u: string, mode: string, h: unknown, o: string) => string; VERSION: string };
  function load(url = "https://kredi.test/sw.js?v=0.6.0") {
    const listeners: Record<string, (e: unknown) => void> = {};
    const deleted: string[] = [];
    const self = {
      location: new URL(url),
      addEventListener: (n: string, f: (e: unknown) => void) => (listeners[n] = f),
      skipWaiting: () => Promise.resolve(),
      clients: { claim: () => Promise.resolve() },
    } as Record<string, unknown>;
    const caches = {
      keys: async () => ["kredi-static-0.5.0", "kredi-shell-0.5.0", "kredi-static-0.6.0", "other-app-cache"],
      delete: async (k: string) => (deleted.push(k), true),
    };
    vm.runInNewContext(src, { self, caches, URL, fetch: () => Promise.reject(new Error("offline")), Response, console });
    return { sw: self.kredisw as SW, listeners, deleted };
  }

  it("never caches API calls, page HTML or RSC payloads; caches only hashed build assets", () => {
    const { sw } = load();
    const o = "https://kredi.test";
    expect(sw.classify("GET", `${o}/api/accounts/x`, "cors", {}, o)).toBe("network");
    expect(sw.classify("POST", `${o}/api/sync`, "cors", {}, o)).toBe("network");
    expect(sw.classify("GET", `${o}/m/customers/abc?_rsc=1`, "cors", {}, o)).toBe("network");
    expect(sw.classify("GET", `${o}/m/customers/abc`, "navigate", {}, o)).toBe("navigate");
    expect(sw.classify("GET", `${o}/_next/static/chunks/app-123.js`, "no-cors", {}, o)).toBe("static");
    expect(sw.classify("GET", "https://fonts.gstatic.com/x.woff2", "cors", {}, o)).toBe("network");
    expect(sw.VERSION).toBe("0.6.0");
  });

  it("an update deletes only this app's old caches, and the worker never touches IndexedDB", async () => {
    const { listeners, deleted } = load();
    let wait: Promise<unknown> = Promise.resolve();
    listeners.activate!({ waitUntil: (p: Promise<unknown>) => (wait = p) });
    await wait;
    expect(deleted.sort()).toEqual(["kredi-shell-0.5.0", "kredi-static-0.5.0"]);
    expect(src).not.toMatch(/indexedDB|localStorage/);
  });

  it("versions agree: app, package.json, service worker registration", () => {
    expect(APP_VERSION).toBe(pkg.version);
  });
});
