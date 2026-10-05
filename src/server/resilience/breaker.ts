import "server-only";
import { inc } from "../metrics";
import { log } from "../log";

/**
 * Circuit breaker for outbound providers (Phase 16 §23). After `threshold`
 * consecutive failures the circuit OPENS: calls fail fast (no network) for
 * `cooldownMs`, then ONE probe is let through (HALF_OPEN); success closes
 * it, failure re-opens it.
 *
 * Process-local on purpose: each instance protects its own threads and
 * sockets. It never decides a financial outcome — callers treat an open
 * circuit exactly like a provider timeout (payment stays pending, message
 * stays queued for retry). State is exported to the health page.
 */
export type BreakerState = "closed" | "open" | "half_open";

interface Breaker {
  state: BreakerState;
  failures: number;
  openedAt: number;
  probing: boolean;
  lastError: string | null;
}

const breakers = new Map<string, Breaker>();

export class CircuitOpenError extends Error {
  constructor(readonly breaker: string) {
    super(`circuit open: ${breaker}`);
    this.name = "CircuitOpenError";
  }
}

export interface BreakerOptions {
  threshold?: number;
  cooldownMs?: number;
}

function get(name: string): Breaker {
  let b = breakers.get(name);
  if (!b) breakers.set(name, (b = { state: "closed", failures: 0, openedAt: 0, probing: false, lastError: null }));
  return b;
}

export async function withBreaker<T>(name: string, fn: () => Promise<T>, opts: BreakerOptions = {}, now: () => number = Date.now): Promise<T> {
  const threshold = opts.threshold ?? 5;
  const cooldownMs = opts.cooldownMs ?? 30_000;
  const b = get(name);
  if (b.state === "open") {
    if (now() - b.openedAt < cooldownMs) {
      inc("circuit_open_rejections");
      throw new CircuitOpenError(name);
    }
    b.state = "half_open";
  }
  if (b.state === "half_open") {
    if (b.probing) {
      inc("circuit_open_rejections");
      throw new CircuitOpenError(name);
    }
    b.probing = true;
  }
  try {
    const out = await fn();
    if (b.state !== "closed") log.info("circuit.closed", { breaker: name });
    b.state = "closed";
    b.failures = 0;
    b.probing = false;
    return out;
  } catch (e) {
    b.failures += 1;
    b.lastError = e instanceof Error ? e.name : "error";
    b.probing = false;
    if (b.state === "half_open" || b.failures >= threshold) {
      log.warn("circuit.opened", { breaker: name, failures: b.failures, lastError: b.lastError });
      b.state = "open";
      b.openedAt = now();
    }
    throw e;
  }
}

export function breakerStates(): { name: string; state: BreakerState; failures: number; lastError: string | null }[] {
  return [...breakers.entries()].map(([name, b]) => ({ name, state: b.state, failures: b.failures, lastError: b.lastError }));
}

/** Tests only. */
export function resetBreakers(): void {
  breakers.clear();
}

/** fetch with a mandatory timeout (Phase 16 §24): no outbound call may hang. */
export function timeoutSignal(ms: number): AbortSignal {
  return AbortSignal.timeout(ms);
}
