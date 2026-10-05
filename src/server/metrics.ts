import "server-only";

/**
 * Process-local counters for events that are not stored in a table
 * (Phase 5 §58), and a rolling window of API request timings (Phase 7 §70).
 * Exported to the admin health page; a metrics backend
 * (Prometheus/OpenTelemetry) can read the same values later. Values reset
 * when the server process restarts, and the page says so.
 */
const counters = new Map<string, number>();
export function inc(name: "receipt_generation_failures" | "webhook_duplicates" | "webhook_rejected" | "api_errors" | "api_requests", by = 1) {
  counters.set(name, (counters.get(name) ?? 0) + by);
}
export function counter(name: string): number {
  return counters.get(name) ?? 0;
}

const WINDOW = 2_000;
const samples: { at: number; ms: number; error: boolean }[] = [];
export const startedAt = Date.now();

export function recordRequest(ms: number, status: number) {
  inc("api_requests");
  if (status >= 500) inc("api_errors");
  samples.push({ at: Date.now(), ms, error: status >= 500 });
  if (samples.length > WINDOW) samples.splice(0, samples.length - WINDOW);
}

/** Requests in the last `windowMs`: count, 5xx rate, p50/p95 latency. */
export function requestStats(windowMs = 5 * 60_000, now = Date.now()) {
  const recent = samples.filter((s) => now - s.at <= windowMs);
  const sorted = recent.map((s) => s.ms).sort((a, b) => a - b);
  const pick = (q: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]! : null);
  return {
    requests: recent.length,
    errorRate: recent.length ? Math.round((recent.filter((s) => s.error).length / recent.length) * 1000) / 10 : null,
    p50Ms: pick(0.5),
    p95Ms: pick(0.95),
    sinceStartMs: now - startedAt,
  };
}
