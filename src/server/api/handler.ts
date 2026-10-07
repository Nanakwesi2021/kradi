import "server-only";
import { randomUUID } from "node:crypto";
import type { z } from "zod";
import { DEFAULT_LOCALE, LOCALE_COOKIE, resolveLocale, type Locale } from "@/i18n/config";
import { translator } from "@/i18n/translate";
import type { ApiErrorBody } from "@/lib/errors";
import { log } from "../log";
import { getDb, type Db } from "../db/client";
import { AppError } from "../errors";
import { loadMerchantContext, type Actor, type MerchantContext } from "../auth/context";
import { actorFromToken, SESSION_COOKIE } from "../auth/service";
import { contextFromApiKey, type ApiScope } from "../auth/api_keys";
import { annotate, newSpanId, runWithContext, traceFromHeader, traceparent } from "../observability/context";
import { consume, LIMITS } from "../resilience/rate-limit";
import { scheduleNotificationWork } from "../background";
import { recordRequest } from "../metrics";
import { assertAdminSession, authorizeAdmin } from "../admin/core";
import type { AdminPermission } from "../admin/rbac";

export function readCookie(req: Request, name: string): string | undefined {
  const header = req.headers.get("cookie");
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return undefined;
}

/**
 * CSRF defence for state-changing requests. Session cookies are SameSite=Lax,
 * and in addition the Origin (or Referer) must match the request host.
 */
function sameOrigin(req: Request): boolean {
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  const origin = req.headers.get("origin") ?? req.headers.get("referer");
  if (!host || !origin) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

type Auth = "none" | "user" | "merchant" | "admin";

interface Ctx<A extends Auth, B> {
  req: Request;
  db: Db;
  body: B;
  params: Record<string, string>;
  requestId: string;
  locale: Locale;
  actor: A extends "none" ? Actor | null : Actor;
  merchant: A extends "merchant" ? MerchantContext : null;
}

interface Options<A extends Auth, S extends z.ZodType | undefined> {
  auth: A;
  body?: S;
  /** Admin routes: the permission checked (and step-up, and denial audit) before the handler runs. */
  permission?: A extends "admin" ? AdminPermission : never;
  /**
   * Public API (/api/v1) only: the route also accepts `Authorization: Bearer
   * kr_live_…` API keys holding this scope. Routes without it never accept a
   * key, whatever the header says.
   */
  apiScope?: A extends "merchant" ? ApiScope : never;
  /**
   * Phase 19 partner endpoints: authenticated by partner credentials or a
   * partner token in the request, never by the session cookie, so CSRF does
   * not apply (server-to-server calls carry no Origin). Only with auth "none";
   * such handlers must not use `actor`.
   */
  csrfExempt?: A extends "none" ? true : never;
}

export function json(data: unknown, init?: ResponseInit) {
  // Merge via Headers: spreading a Headers instance would silently drop Set-Cookie.
  const headers = new Headers(init?.headers);
  headers.set("Cache-Control", "no-store");
  return Response.json(data, { ...init, headers });
}

/**
 * Response standard (Phase 3 §34).
 * Success:   { data, requestId }   + for money mutations: reference, status
 * Failure:   { error: { code, message, fields?, details?, requestId } }
 * `message` is a safe, translated sentence; internals never leave the server.
 */
export class Financial {
  constructor(
    readonly data: unknown,
    readonly reference: string,
    readonly status: "posted" | "reversed" | "replayed",
  ) {}
}

/** Wraps a ledger mutation result so the envelope carries reference and status. */
export function financial(result: { transaction: { reference: string; status: string }; replayed: boolean }) {
  return new Financial(result, result.transaction.reference, result.replayed ? "replayed" : (result.transaction.status as "posted" | "reversed"));
}

export function errorResponse(e: AppError, requestId: string, locale: Locale = DEFAULT_LOCALE) {
  const t = translator(locale);
  const { fields, ...rest } = (e.details ?? {}) as { fields?: Record<string, string> } & Record<string, unknown>;
  const body: ApiErrorBody = {
    error: {
      code: e.code,
      message: t(`errors.${e.code}`),
      ...(fields ? { fields } : {}),
      ...(Object.keys(rest).length ? { details: rest } : {}),
      requestId,
    },
  };
  return json(body, { status: e.status, headers: { "X-Request-Id": requestId } });
}

/**
 * Every API route goes through here: request id, CSRF check, session →
 * actor, shop membership → merchant context, schema validation, and
 * translation of failures into stable error codes. Unknown errors are
 * logged server-side and returned as INTERNAL without internals.
 */
export function route<A extends Auth, S extends z.ZodType | undefined = undefined>(
  opts: Options<A, S>,
  handler: (ctx: Ctx<A, S extends z.ZodType ? z.infer<S> : undefined>) => Promise<Response | unknown>,
) {
  return async (req: Request, routeCtx?: { params?: Promise<Record<string, string>> }): Promise<Response> => {
    const requestId = randomUUID();
    const trace = traceFromHeader(req.headers.get("traceparent"));
    const obs = { requestId, traceId: trace.traceId, spanId: newSpanId() };
    return runWithContext(obs, () => handle(req, routeCtx, requestId, obs));
  };

  async function handle(req: Request, routeCtx: { params?: Promise<Record<string, string>> } | undefined, requestId: string, obs: { traceId: string; spanId: string }): Promise<Response> {
    const started = Date.now();
    const path = new URL(req.url).pathname;
    const traceHeaders = { "X-Request-Id": requestId, "X-Trace-Id": obs.traceId, traceparent: traceparent(obs) };
    let locale: Locale = resolveLocale({ cookie: readCookie(req, LOCALE_COOKIE), acceptLanguage: req.headers.get("accept-language") });
    let actorId: string | null = null;
    let apiKeyId: string | null = null;
    try {
      const bearer = opts.apiScope ? /^Bearer (kr_live_\S+)$/.exec(req.headers.get("authorization") ?? "")?.[1] : undefined;
      // CSRF: cookie-authenticated writes must be same-origin. A Bearer API key is not sent
      // automatically by browsers, so key requests are exempt (and never read the cookie).
      if (!bearer && !opts.csrfExempt && req.method !== "GET" && req.method !== "HEAD" && !sameOrigin(req)) throw new AppError("FORBIDDEN", { reason: "origin" });
      const db = await getDb();

      let actor: Actor | null = null;
      let merchant: MerchantContext | null = null;
      if (bearer) {
        const key = await contextFromApiKey(db, bearer, requestId);
        if (!key) throw new AppError("UNAUTHENTICATED", { reason: "api_key" });
        if (!key.scopes.includes(opts.apiScope!)) throw new AppError("FORBIDDEN", { reason: "api_scope", scope: opts.apiScope });
        actor = key.actor;
        merchant = key.merchant;
        apiKeyId = key.keyId;
        const perKey = await consume(db, `k:${key.keyId}`, LIMITS.apiKeyPerMin, 60);
        const perShop = perKey.allowed ? await consume(db, `ks:${key.merchant.shop.id}`, LIMITS.apiShopPerMin, 60) : perKey;
        if (!perKey.allowed || !perShop.allowed) throw new AppError("RATE_LIMITED", { retryAfterSec: Math.max(perKey.retryAfterSec, perShop.retryAfterSec) });
      } else {
        actor = await actorFromToken(db, readCookie(req, SESSION_COOKIE), requestId);
      }

      if (opts.auth !== "none" && !actor) {
        throw new AppError(readCookie(req, SESSION_COOKIE) ? "SESSION_EXPIRED" : "UNAUTHENTICATED");
      }
      if (actor) {
        locale = actor.locale;
        actorId = actor.userId;
        annotate({ actorId });
      }
      if (opts.auth === "admin") {
        assertAdminSession(actor!);
        if (opts.permission) await authorizeAdmin(db, actor!, opts.permission, { entityType: "api", entityId: path });
      }
      if (opts.auth === "merchant") {
        merchant ??= await loadMerchantContext(db, actor!);
        if (!merchant) throw new AppError("SHOP_REQUIRED");
        annotate({ shopId: merchant.shop.id, organizationId: merchant.shop.merchantId });
      }
      // Per-person request budget (all instances share it). Keys have their own buckets above.
      if (actor && !apiKeyId) {
        const write = req.method !== "GET" && req.method !== "HEAD";
        const r = await consume(db, `u:${actor.userId}:${write ? "w" : "r"}`, write ? LIMITS.actorWritePerMin : LIMITS.actorReadPerMin, 60);
        if (!r.allowed) throw new AppError("RATE_LIMITED", { retryAfterSec: r.retryAfterSec });
      }

      let body: unknown = undefined;
      if (opts.body) {
        let raw: unknown;
        try {
          raw = await req.json();
        } catch {
          throw new AppError("VALIDATION", { fields: { body: "invalid_json" } });
        }
        const parsed = opts.body.safeParse(raw);
        if (!parsed.success) {
          const fields: Record<string, string> = {};
          for (const issue of parsed.error.issues) fields[issue.path.join(".") || "body"] = issue.message;
          throw new AppError("VALIDATION", { fields });
        }
        body = parsed.data;
      }

      const params = (await routeCtx?.params) ?? {};
      const result = await handler({
        req,
        db,
        body: body as never,
        params,
        requestId,
        locale,
        actor: actor as never,
        merchant: merchant as never,
      });
      // Any successful write may have emitted domain events: let the
      // notification worker pick them up after the response is sent.
      if (req.method !== "GET" && req.method !== "HEAD") scheduleNotificationWork(db);
      if (result instanceof Response) {
        for (const [k, v] of Object.entries(traceHeaders)) result.headers.set(k, v);
        recordRequest(Date.now() - started, result.status, path);
        log.info("api", { method: req.method, path, status: result.status, ms: Date.now() - started, actorId, ...(apiKeyId ? { apiKeyId } : {}) });
        return result;
      }
      const envelope =
        result instanceof Financial
          ? { data: result.data, reference: result.reference, status: result.status, requestId }
          : { data: result ?? null, requestId };
      log.info("api", {
        method: req.method,
        path,
        status: 200,
        ms: Date.now() - started,
        actorId,
        ...(apiKeyId ? { apiKeyId } : {}),
        ...(result instanceof Financial ? { reference: result.reference, txStatus: result.status } : {}),
      });
      recordRequest(Date.now() - started, 200, path);
      return json(envelope, { headers: traceHeaders });
    } catch (e) {
      if (e instanceof AppError) {
        recordRequest(Date.now() - started, e.status, path);
        log.warn("api", { method: req.method, path, status: e.status, errorCode: e.code, ms: Date.now() - started, actorId });
        const res = errorResponse(e, requestId, locale);
        for (const [k, v] of Object.entries(traceHeaders)) res.headers.set(k, v);
        const retry = (e.details as { retryAfterSec?: number } | undefined)?.retryAfterSec;
        if (e.code === "RATE_LIMITED" && retry) res.headers.set("Retry-After", String(retry));
        return res;
      }
      recordRequest(Date.now() - started, 500, path);
      log.error("api", { method: req.method, path, status: 500, ms: Date.now() - started, actorId, error: e });
      const res = errorResponse(new AppError("INTERNAL"), requestId, locale);
      for (const [k, v] of Object.entries(traceHeaders)) res.headers.set(k, v);
      return res;
    }
  }
}

export function sessionCookie(token: string, expires: Date): string {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Expires=${expires.toUTCString()}${secure}`;
}

export function clearSessionCookie(): string {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`;
}

export function localeCookie(locale: Locale): string {
  return `${LOCALE_COOKIE}=${locale}; Path=/; SameSite=Lax; Max-Age=31536000`;
}
