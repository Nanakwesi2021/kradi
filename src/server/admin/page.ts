import "server-only";
import { redirect } from "next/navigation";
import { getLocale, getT, requireActor } from "../page";
import { assertAdminSession, type AdminActor } from "./core";
import { adminCan, type AdminPermission } from "./rbac";
import { AppError } from "../errors";

/**
 * Admin server pages (Phase 7 §63): the same role/permission rules as the
 * API, evaluated before any data is read. A missing permission renders the
 * "not allowed" state; the domain services check again on every call.
 */
export async function adminPage(permission?: AdminPermission) {
  const actor = await requireActor();
  const [t, locale] = [await getT(), await getLocale()];
  try {
    assertAdminSession(actor);
  } catch (e) {
    if (e instanceof AppError && e.code === "SESSION_EXPIRED") redirect("/session-expired");
    return { allowed: false as const, t, locale, actor: null };
  }
  const admin = actor as AdminActor;
  const can = (p: AdminPermission) => adminCan(admin.adminRole, p);
  return { allowed: permission ? can(permission) : true, t, locale, actor: admin, can };
}

/** Search params as plain strings (first value only). */
export function plain(sp: Record<string, string | string[] | undefined>): Record<string, string | undefined> {
  return Object.fromEntries(Object.entries(sp).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]));
}
