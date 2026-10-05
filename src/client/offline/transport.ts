import type { ApiResult } from "../api";
import type { TransportResult, WireResult } from "./engine";

/**
 * How an answer to POST /api/sync is read by the engine. Shared by the
 * browser transport and the tests, so both see exactly the same mapping.
 */
export function toTransportResult(r: ApiResult<{ results: WireResult[] }>): TransportResult {
  if (r.ok) return { kind: "ok", results: r.data.results };
  if (r.network) return { kind: r.code === "TIMEOUT" ? "timeout" : "network" };
  if (r.code === "UNAUTHENTICATED" || r.code === "SESSION_EXPIRED") return { kind: "auth" };
  // Phase 13: wrong shop for this queue, or this device revoked here → keep everything queued.
  if (r.code === "FORBIDDEN" && (r.details?.reason === "shop_context" || r.details?.reason === "device_revoked")) return { kind: "context" };
  if (r.code === "FORBIDDEN" || r.code === "SHOP_REQUIRED") return { kind: "forbidden", code: r.code };
  if (r.code === "VERSION_MISMATCH") return { kind: "version", details: r.details };
  if (r.code === "VALIDATION") return { kind: "invalid" };
  return { kind: "server", code: r.code };
}
