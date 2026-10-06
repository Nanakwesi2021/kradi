import "server-only";

/**
 * Process-local counters for events that are not stored in a table
 * (Phase 5 §58), and a rolling window of API request timings (Phase 7 §70).
 * Exported to the admin health page; a metrics backend
 * (Prometheus/OpenTelemetry) can read the same values later. Values reset
 * when the server process restarts, and the page says so.
 */
const counters = new Map<string, number>();
export type CounterName =
  | "receipt_generation_failures"
  | "webhook_duplicates"
  | "webhook_rejected"
  | "api_errors"
  | "api_requests"
  | "outbound_webhook_delivered"
  | "outbound_webhook_failed"
  | "outbound_webhook_dead"
  | "circuit_open_rejections"
  | "rate_limited"
  | "idempotency_conflicts"
  | "finance_journal_posted"
  | "finance_exceptions_created"
  | "finance_settlement_imported"
  | "finance_refunds_completed"
  | "finance_refunds_failed"
  | "finance_payment_postings_recovered";
export function inc(name: CounterName, by = 1) {
  counters.set(name, (counters.get(name) ?? 0) + by);
}
export function counter(name: string): number {
  return counters.get(name) ?? 0;
}

const WINDOW = 5_000;
const samples: { at: number; ms: number; error: boolean; route: string }[] = [];
export const startedAt = Date.now();

/** /api/accounts/7c1e…/payment → /api/accounts/:id/payment (bounded label cardinality). */
export function routeLabel(path: string): string {
  return path
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ":id")
    .replace(/\/[A-Z]-[0-9A-Z]{6,}/g, "/:ref")
    .replace(/\/\d+(?=\/|$)/g, "/:n")
    .slice(0, 80);
}

export function recordRequest(ms: number, status: number, path = "") {
  inc("api_requests");
  if (status >= 500) inc("api_errors");
  samples.push({ at: Date.now(), ms, error: status >= 500, route: routeLabel(path) });
  if (samples.length > WINDOW) samples.splice(0, samples.length - WINDOW);
}

/** Per-route latency SLI over the window (p50/p95/p99, 5xx count). */
export function routeStats(windowMs = 5 * 60_000, now = Date.now()) {
  const by = new Map<string, number[]>();
  const errors = new Map<string, number>();
  for (const s of samples) {
    if (now - s.at > windowMs) continue;
    (by.get(s.route) ?? by.set(s.route, []).get(s.route)!).push(s.ms);
    if (s.error) errors.set(s.route, (errors.get(s.route) ?? 0) + 1);
  }
  return [...by.entries()]
    .map(([route, ms]) => {
      ms.sort((a, b) => a - b);
      const q = (p: number) => ms[Math.min(ms.length - 1, Math.floor(p * ms.length))]!;
      return { route, requests: ms.length, errors5xx: errors.get(route) ?? 0, p50Ms: q(0.5), p95Ms: q(0.95), p99Ms: q(0.99) };
    })
    .sort((a, b) => b.requests - a.requests)
    .slice(0, 50);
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
    p99Ms: pick(0.99),
    sinceStartMs: now - startedAt,
  };
}
