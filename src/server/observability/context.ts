import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";

/**
 * Request-scoped observability context (Phase 16 §7–§8). Set once by the API
 * handler (and by scheduled jobs), read by the logger, by domain-event
 * emission (correlation id) and by outbound calls (trace propagation), so
 * call sites never thread ids by hand.
 *
 * trace_id follows W3C Trace Context: an incoming `traceparent` header is
 * continued (same trace, new span), otherwise a new trace starts. No tracing
 * backend is attached yet; the ids are in every log line and outbound
 * webhook so one operation can be followed across services.
 */
export interface ObsContext {
  requestId: string;
  traceId: string;
  spanId: string;
  actorId?: string | null;
  shopId?: string | null;
  organizationId?: string | null;
  operation?: string;
}

const als = new AsyncLocalStorage<ObsContext>();

const TRACEPARENT = /^00-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$/;

export function newSpanId(): string {
  return randomBytes(8).toString("hex");
}

/** Continue an incoming W3C trace, or start one. All-zero ids are invalid per spec. */
export function traceFromHeader(header: string | null | undefined): { traceId: string; parentSpanId: string | null } {
  const m = header ? TRACEPARENT.exec(header.trim().toLowerCase()) : null;
  if (m && !/^0+$/.test(m[1]!) && !/^0+$/.test(m[2]!)) return { traceId: m[1]!, parentSpanId: m[2]! };
  return { traceId: randomBytes(16).toString("hex"), parentSpanId: null };
}

export function traceparent(ctx: Pick<ObsContext, "traceId" | "spanId">): string {
  return `00-${ctx.traceId}-${ctx.spanId}-01`;
}

export function runWithContext<T>(ctx: ObsContext, fn: () => T): T {
  return als.run(ctx, fn);
}

export function currentContext(): ObsContext | undefined {
  return als.getStore();
}

/** Adds fields (actor, shop) once they are known, e.g. after authentication. */
export function annotate(fields: Partial<Pick<ObsContext, "actorId" | "shopId" | "organizationId" | "operation">>): void {
  const c = als.getStore();
  if (c) Object.assign(c, fields);
}
