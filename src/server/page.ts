import "server-only";
import { randomUUID } from "node:crypto";
import { cache } from "react";
import { cookies, headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { LOCALE_COOKIE, resolveLocale, type Locale } from "@/i18n/config";
import { translator, type TKey } from "@/i18n/translate";
import { and, eq } from "drizzle-orm";
import { getDb } from "./db/client";
import { organizationMembers } from "./db/schema";
import { actorFromToken, SESSION_COOKIE } from "./auth/service";
import { loadMerchantContext, type Actor, type MerchantContext } from "./auth/context";
import { can, type Permission } from "./auth/permissions";
import { AppError } from "./errors";

/**
 * Server Component helpers. Pages call domain services directly (no HTTP hop)
 * with the same actor/merchant context the API uses, so authorization rules
 * are identical on both paths.
 */
export const getActor = cache(async (): Promise<Actor | null> => {
  const jar = await cookies();
  const db = await getDb();
  return actorFromToken(db, jar.get(SESSION_COOKIE)?.value, randomUUID());
});

export const getLocale = cache(async (): Promise<Locale> => {
  const actor = await getActor();
  if (actor) return actor.locale;
  return resolveLocale({ cookie: (await cookies()).get(LOCALE_COOKIE)?.value, acceptLanguage: (await headers()).get("accept-language") });
});

export async function getT() {
  return translator(await getLocale());
}

export async function requireActor(): Promise<Actor> {
  const actor = await getActor();
  if (!actor) {
    const hadSession = (await cookies()).has(SESSION_COOKIE);
    redirect(hadSession ? "/session-expired" : "/welcome");
  }
  return actor;
}

export const requireMerchant = cache(async (): Promise<MerchantContext> => {
  const actor = await requireActor();
  const db = await getDb();
  const ctx = await loadMerchantContext(db, actor);
  if (!ctx) {
    // Phase 13: organization-only roles (regional manager, finance…) have no shop to operate.
    const [m] = await db.select({ id: organizationMembers.id }).from(organizationMembers).where(and(eq(organizationMembers.userId, actor.userId), eq(organizationMembers.status, "active"))).limit(1);
    redirect(m ? "/org" : "/onboarding");
  }
  if (ctx.shop.status !== "active") redirect("/suspended");
  return ctx;
});

/** For owner-only pages: renders the forbidden state instead of the page. */
export async function merchantCan(permission: Permission) {
  const ctx = await requireMerchant();
  return { ctx, allowed: can(ctx.role, permission) };
}

/** Maps domain NOT_FOUND to the 404 page (another shop's id looks like a missing id). */
export async function orNotFound<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (e) {
    if (e instanceof AppError && e.code === "NOT_FOUND") notFound();
    throw e;
  }
}

/** Localised document title for a page (`export const generateMetadata = pageTitle("titles.home")`). */
export function pageTitle(key: TKey) {
  return async (): Promise<{ title: string }> => ({ title: (await getT())(key) });
}
