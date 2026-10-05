import "server-only";
import type { Executor } from "../db/client";
import { AppError } from "../errors";
import type { Actor } from "../auth/context";
import { writeAudit, type AuditAction } from "../domain/audit";
import { ADMIN_SESSION_TTL_MS, STEP_UP, STEP_UP_WINDOW_MS, adminCan, type AdminPermission, type AdminRole } from "./rbac";

/**
 * The single admin authorization gate (Phase 7 §5–6, §54, §63–64).
 * Every admin read and write goes through `requireAdminPermission` (reads)
 * or `authorizeAdmin` (writes and sensitive reads), never through a hidden
 * button. A refusal is itself audited.
 */
export type AdminActor = Actor & { adminRole: AdminRole };

export function isAdmin(actor: Actor | null | undefined): actor is AdminActor {
  return Boolean(actor?.adminRole);
}

/** Session rules for admins: 12 h maximum age, whatever the cookie says. */
export function assertAdminSession(actor: Actor, now = Date.now()): asserts actor is AdminActor {
  if (!actor.adminRole) throw new AppError("FORBIDDEN", { reason: "admin_only" });
  if (actor.sessionCreatedAt && now - actor.sessionCreatedAt.getTime() > ADMIN_SESSION_TTL_MS) throw new AppError("SESSION_EXPIRED", { reason: "admin_session_age" });
}

/** Cheap check for reads (no audit write). */
export function requireAdminPermission(actor: Actor, permission: AdminPermission): asserts actor is AdminActor {
  assertAdminSession(actor);
  if (!adminCan(actor.adminRole, permission)) throw new AppError("FORBIDDEN", { reason: "admin_permission", permission });
}

export function hasRecentStepUp(actor: Actor, now = Date.now()): boolean {
  return Boolean(actor.reauthenticatedAt && now - actor.reauthenticatedAt.getTime() <= STEP_UP_WINDOW_MS);
}

/**
 * Writes and sensitive reads: permission, then step-up for high-risk
 * permissions. A refusal leaves an `admin.denied` audit record (who, role,
 * permission, target) — useful to spot probing and privilege escalation.
 */
export async function authorizeAdmin(
  db: Executor,
  actor: Actor,
  permission: AdminPermission,
  target: { entityType: string; entityId?: string | null; shopId?: string | null } = { entityType: "platform" },
): Promise<AdminActor> {
  try {
    requireAdminPermission(actor, permission);
    if (STEP_UP.has(permission) && !hasRecentStepUp(actor)) throw new AppError("REAUTH_REQUIRED", { permission });
    return actor;
  } catch (e) {
    if (e instanceof AppError) {
      await writeAudit(db, {
        shopId: target.shopId ?? null,
        actorUserId: actor.userId,
        action: "admin.denied",
        entityType: target.entityType,
        entityId: target.entityId ?? null,
        requestId: actor.requestId,
        metadata: { role: actor.adminRole, permission, code: e.code, result: "denied" },
      });
    }
    throw e;
  }
}

/** Audit record for an admin action, with the fields §6/§64 require. */
export function adminAudit(
  db: Executor,
  actor: AdminActor,
  e: {
    action: AuditAction;
    permission: AdminPermission;
    entityType: string;
    entityId?: string | null;
    shopId?: string | null;
    merchantId?: string | null;
    reason?: string | null;
    result?: "success" | "failed";
    metadata?: Record<string, unknown>;
  },
) {
  return writeAudit(db, {
    shopId: e.shopId ?? null,
    actorUserId: actor.userId,
    action: e.action,
    entityType: e.entityType,
    entityId: e.entityId ?? null,
    requestId: actor.requestId,
    metadata: {
      role: actor.adminRole,
      permission: e.permission,
      ...(e.merchantId ? { merchantId: e.merchantId } : {}),
      ...(e.reason ? { reason: e.reason } : {}),
      result: e.result ?? "success",
      ...e.metadata,
    },
  });
}

/** Reasons for high-impact actions: required, short, plain text (§53). */
export function requireReason(reason: string | undefined | null): string {
  const r = (reason ?? "").trim();
  if (r.length < 5 || r.length > 500 || /[<>\u0000-\u001f]/.test(r)) throw new AppError("VALIDATION", { fields: { reason: "reason" } });
  return r;
}
