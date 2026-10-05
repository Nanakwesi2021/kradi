"use client";

import { isErrorCode, type ErrorCode } from "@/lib/errors";

export type ApiResult<T> =
  | { ok: true; data: T; reference?: string; status?: string; requestId?: string }
  | {
      ok: false;
      code: ErrorCode;
      /** Safe, translated sentence from the server (when it answered). */
      message?: string;
      fields?: Record<string, string>;
      details?: Record<string, unknown>;
      requestId?: string;
      status: number;
      network: boolean;
    };

const TIMEOUT_MS = 15_000;

/** What happened to a request, for the network state engine (Phase 6 §4). */
export type ApiObservation = { type: "response"; ms: number; serverError: boolean } | { type: "network_error" } | { type: "timeout" };
let observer: ((o: ApiObservation) => void) | null = null;
export function setApiObserver(fn: ((o: ApiObservation) => void) | null) {
  observer = fn;
}

/**
 * The only way client code talks to the API. Never throws: every failure
 * becomes a stable error code the UI can translate. `network: true` means
 * the request may not have reached the server; money operations then go to
 * the offline queue with the same operation id, so a retry cannot double-post.
 */
export async function api<T>(
  path: string,
  init: { method?: string; body?: unknown; timeoutMs?: number; headers?: Record<string, string>; authRedirect?: boolean } = {},
): Promise<ApiResult<T>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), init.timeoutMs ?? TIMEOUT_MS);
  const started = Date.now();
  try {
    const res = await fetch(path, {
      method: init.method ?? (init.body === undefined ? "GET" : "POST"),
      headers: { ...(init.body === undefined ? {} : { "content-type": "application/json" }), ...init.headers },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      credentials: "same-origin",
      signal: controller.signal,
      cache: "no-store",
    });
    observer?.({ type: "response", ms: Date.now() - started, serverError: res.status >= 500 });
    const json: unknown = await res.json().catch(() => null);
    if (res.ok) {
      const env = json as { data: T; reference?: string; status?: string; requestId?: string };
      return { ok: true, data: env.data, reference: env.reference, status: env.status, requestId: env.requestId };
    }
    const err = (
      json as {
        error?: { code?: unknown; message?: string; fields?: Record<string, string>; details?: Record<string, unknown>; requestId?: string };
      } | null
    )?.error;
    const code = isErrorCode(err?.code) ? err.code : "INTERNAL";
    if ((code === "UNAUTHENTICATED" || code === "SESSION_EXPIRED") && init.authRedirect !== false && typeof window !== "undefined") {
      // Full navigation on purpose: a dead session must not keep client state alive.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign("/session-expired");
    }
    return {
      ok: false,
      code,
      message: err?.message,
      fields: err?.fields,
      details: err?.details,
      requestId: err?.requestId,
      status: res.status,
      network: false,
    };
  } catch (e) {
    const aborted = e instanceof DOMException && e.name === "AbortError";
    observer?.({ type: aborted ? "timeout" : "network_error" });
    return { ok: false, code: aborted ? "TIMEOUT" : "NETWORK", status: 0, network: true };
  } finally {
    clearTimeout(timer);
  }
}

export function newOperationId(): string {
  return crypto.randomUUID();
}

const DEVICE_KEY = "kredi_device_id";
/** Random per-install id sent with money operations (traceability, never identity). */
export function deviceId(): string | undefined {
  try {
    let id = localStorage.getItem(DEVICE_KEY);
    if (!id) {
      id = crypto.randomUUID().replace(/-/g, "");
      localStorage.setItem(DEVICE_KEY, id);
    }
    return id;
  } catch {
    return undefined;
  }
}

export type ProductEvent = "qr_scan_started" | "offline_transaction_queued" | "receipt_shared" | "flow_completed" | "flow_abandoned";
type EventSink = (name: ProductEvent, props?: Record<string, string | number | boolean>) => void;
let offlineSink: EventSink | null = null;
/** Where events go when they cannot be sent now (the IndexedDB analytics queue, Phase 6 §48). */
export function setOfflineEventSink(fn: EventSink | null) {
  offlineSink = fn;
}

/** Fire-and-forget product event (allow-listed server-side; never PII or amounts). */
export function trackEvent(name: ProductEvent, props?: Record<string, string | number | boolean>): void {
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    offlineSink?.(name, props);
    return;
  }
  void api("/api/events", { body: { name, props }, timeoutMs: 5_000 }).then((r) => {
    if (!r.ok && r.network) offlineSink?.(name, props);
  });
}
