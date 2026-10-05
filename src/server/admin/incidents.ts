import "server-only";
import { randomInt } from "node:crypto";
import { asc, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client";
import { incidentEvents, incidents, users } from "../db/schema";
import { AppError } from "../errors";
import type { Actor } from "../auth/context";
import { adminAudit, authorizeAdmin, requireAdminPermission } from "./core";

/**
 * Platform incidents (Phase 7 §71). Not support cases: an incident is about
 * a service (API, database, payments, notifications, sync, admin) and its
 * impact on everyone; a case is about one merchant or customer.
 *
 * Severity
 *   p1  money at risk or the platform unusable for most merchants
 *   p2  a core service down or degraded for many (payments, sync, messages)
 *   p3  partial degradation with a workaround
 *   p4  minor issue, no user impact yet
 */
export const INCIDENT_STATUSES = ["investigating", "identified", "monitoring", "resolved"] as const;
export const INCIDENT_SEVERITIES = ["p1", "p2", "p3", "p4"] as const;
export const SERVICES = ["api", "database", "payments", "notifications", "sync", "admin"] as const;

const text = (max: number) => z.string().trim().min(3).max(max).refine((v) => !/[<>\u0000-\u0008\u000b-\u001f]/.test(v), "text");
export const incidentCreate = z.object({ title: text(140), severity: z.enum(INCIDENT_SEVERITIES), service: z.enum(SERVICES), impact: text(1000) }).strict();
export const incidentUpdate = z
  .object({ status: z.enum(INCIDENT_STATUSES).optional(), severity: z.enum(INCIDENT_SEVERITIES).optional(), note: text(2000).optional(), resolution: text(2000).optional() })
  .strict()
  .refine((v) => Object.keys(v).length > 0, "empty");

const ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

export async function createIncident(db: Db, actor: Actor, input: z.infer<typeof incidentCreate>) {
  const admin = await authorizeAdmin(db, actor, "incident.manage", { entityType: "incident" });
  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(incidents)
      .values({ reference: `INC-${Array.from({ length: 6 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("")}`, ...input, ownerId: admin.userId, createdBy: admin.userId })
      .returning({ id: incidents.id, reference: incidents.reference });
    await tx.insert(incidentEvents).values({ incidentId: row!.id, kind: "created", actorUserId: admin.userId, body: input.impact, toValue: "investigating" });
    await adminAudit(tx, admin, { action: "incident.created", permission: "incident.manage", entityType: "incident", entityId: row!.id, metadata: { reference: row!.reference, severity: input.severity, service: input.service } });
    return row!;
  });
}

export async function updateIncident(db: Db, actor: Actor, id: string, input: z.infer<typeof incidentUpdate>) {
  const admin = await authorizeAdmin(db, actor, "incident.manage", { entityType: "incident", entityId: id });
  const [i] = await db.select().from(incidents).where(eq(incidents.id, id));
  if (!i) throw new AppError("NOT_FOUND");
  if (i.status === "resolved" && input.status !== "investigating") throw new AppError("CONFLICT", { reason: "resolved" });
  if (input.status === "resolved" && !input.resolution && !i.resolution) throw new AppError("VALIDATION", { fields: { resolution: "required" } });
  const now = new Date();
  return db.transaction(async (tx) => {
    const patch: Partial<typeof incidents.$inferInsert> = { updatedAt: now };
    if (input.severity && input.severity !== i.severity) {
      patch.severity = input.severity;
      await tx.insert(incidentEvents).values({ incidentId: id, kind: "severity_changed", actorUserId: admin.userId, fromValue: i.severity, toValue: input.severity });
    }
    if (input.status && input.status !== i.status) {
      patch.status = input.status;
      patch.resolvedAt = input.status === "resolved" ? now : null;
      await tx.insert(incidentEvents).values({ incidentId: id, kind: input.status === "resolved" ? "resolved" : "status_changed", actorUserId: admin.userId, fromValue: i.status, toValue: input.status, body: input.resolution ?? null });
    }
    if (input.resolution) patch.resolution = input.resolution;
    if (input.note) await tx.insert(incidentEvents).values({ incidentId: id, kind: "update", actorUserId: admin.userId, body: input.note });
    await tx.update(incidents).set(patch).where(eq(incidents.id, id));
    await adminAudit(tx, admin, { action: "incident.updated", permission: "incident.manage", entityType: "incident", entityId: id, metadata: { changes: Object.keys(input), status: patch.status ?? i.status } });
    return { id, status: patch.status ?? i.status };
  });
}

export async function listIncidents(db: Db, actor: Actor, q: { open?: boolean } = {}) {
  requireAdminPermission(actor, "incident.view");
  return db
    .select({ id: incidents.id, reference: incidents.reference, title: incidents.title, severity: incidents.severity, status: incidents.status, service: incidents.service, startedAt: incidents.startedAt, resolvedAt: incidents.resolvedAt, ownerName: users.name })
    .from(incidents)
    .leftJoin(users, eq(users.id, incidents.ownerId))
    .where(q.open ? inArray(incidents.status, ["investigating", "identified", "monitoring"]) : undefined)
    .orderBy(asc(incidents.severity), desc(incidents.startedAt))
    .limit(100);
}

export async function incidentDetail(db: Db, actor: Actor, id: string) {
  requireAdminPermission(actor, "incident.view");
  const [i] = await db.select().from(incidents).where(eq(incidents.id, id));
  if (!i) throw new AppError("NOT_FOUND");
  const timeline = await db
    .select({ id: incidentEvents.id, kind: incidentEvents.kind, body: incidentEvents.body, fromValue: incidentEvents.fromValue, toValue: incidentEvents.toValue, createdAt: incidentEvents.createdAt, actorName: users.name })
    .from(incidentEvents)
    .leftJoin(users, eq(users.id, incidentEvents.actorUserId))
    .where(eq(incidentEvents.incidentId, id))
    .orderBy(asc(incidentEvents.createdAt));
  return { incident: i, timeline };
}

/** Public/internal status page model (§72): service + state only, no internals. */
export async function serviceStatus(db: Db) {
  const open = await db.select({ service: incidents.service, severity: incidents.severity }).from(incidents).where(inArray(incidents.status, ["investigating", "identified", "monitoring"]));
  return SERVICES.filter((s) => s !== "admin").map((s) => {
    const worst = open.filter((o) => o.service === s).map((o) => o.severity).sort()[0];
    return { service: s, status: !worst ? "operational" : worst === "p1" ? "major_outage" : worst === "p2" ? "partial_outage" : "degraded" };
  });
}
