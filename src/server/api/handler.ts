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
    const started = Date.now();
    let locale: Locale = resolveLocale({ cookie: readCookie(req, LOCALE_COOKIE), acceptLanguage: req.headers.get("accept-language") });
    let actorId: string | null = null;
    try {
      if (req.method !== "GET" && req.method !== "HEAD" && !sameOrigin(req)) throw new AppError("FORBIDDEN", { reason: "origin" });
      const db = await getDb();

      const actor = await actorFromToken(db, readCookie(req, SESSION_COOKIE), requestId);
      if (opts.auth !== "none" && !actor) {
        throw new AppError(readCookie(req, SESSION_COOKIE) ? "SESSION_EXPIRED" : "UNAUTHENTICATED");
      }
      if (actor) {
        locale = actor.locale;
        actorId = actor.userId;
      }
      if (opts.auth === "admin") {
        assertAdminSession(actor!);
        if (opts.permission) await authorizeAdmin(db, actor!, opts.permission, { entityType: "api", entityId: new URL(req.url).pathname });
      }
      let merchant: MerchantContext | null = null;
      if (opts.auth === "merchant") {
        merchant = await loadMerchantContext(db, actor!);
        if (!merchant) throw new AppError("SHOP_REQUIRED");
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
      const path = new URL(req.url).pathname;
      // Any successful write may have emitted domain events: let the
      // notification worker pick them up after the response is sent.
      if (req.method !== "GET" && req.method !== "HEAD") scheduleNotificationWork(db);
      if (result instanceof Response) {
        result.headers.set("X-Request-Id", requestId);
        recordRequest(Date.now() - started, result.status);
        log.info("api", { requestId, method: req.method, path, status: result.status, ms: Date.now() - started, actorId });
        return result;
      }
      const envelope =
        result instanceof Financial
          ? { data: result.data, reference: result.reference, status: result.status, requestId }
          : { data: result ?? null, requestId };
      log.info("api", {
        requestId,
        method: req.method,
        path,
        status: 200,
        ms: Date.now() - started,
        actorId,
        ...(result instanceof Financial ? { reference: result.reference, txStatus: result.status } : {}),
      });
      recordRequest(Date.now() - started, 200);
      return json(envelope, { headers: { "X-Request-Id": requestId } });
    } catch (e) {
      const path = new URL(req.url).pathname;
      if (e instanceof AppError) {
        recordRequest(Date.now() - started, e.status);
        log.warn("api", { requestId, method: req.method, path, status: e.status, code: e.code, ms: Date.now() - started, actorId });
        return errorResponse(e, requestId, locale);
      }
      recordRequest(Date.now() - started, 500);
      log.error("api", { requestId, method: req.method, path, status: 500, ms: Date.now() - started, actorId, error: e });
      return errorResponse(new AppError("INTERNAL"), requestId, locale);
    }
  };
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
