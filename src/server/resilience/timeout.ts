import "server-only";

export class TimeoutError extends Error {
  constructor(label: string) {
    super(label);
    this.name = "TimeoutError";
  }
}

/**
 * Bounds any provider call that does not accept an AbortSignal (Phase 16
 * §24). The underlying call is not cancelled, only no longer awaited: it
 * must therefore be idempotent on the provider side (idempotency key), which
 * every money-adjacent adapter call is.
 */
export function withTimeout<T>(p: Promise<T>, ms: number, label = "timeout"): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p.finally(() => clearTimeout(timer)),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new TimeoutError(label)), ms);
    }),
  ]);
}
