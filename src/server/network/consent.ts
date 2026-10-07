import "server-only";
import { and, desc, eq, inArray } from "drizzle-orm";
import type { Executor } from "../db/client";
import { customers, networkConsentEvents, networkConsents } from "../db/schema";
import { CONSENT_VERSION, type ConsentCategory, type ConsentPurpose } from "./model";

/**
 * Network consent (Phase 19 §11–§13). One row per (customer, recipient,
 * purpose) at a time; categories are explicit; history is append-only
 * (`network_consent_events`) and consent rows can never be deleted.
 * Revocation stops future sharing; it never alters financial records.
 */
type Actor = { type: "customer" | "system" | "admin"; id: string | null; requestId?: string | null };

export async function grantConsent(
  db: Executor,
  input: { customerId: string; recipientType: "shop" | "partner"; recipientId: string; purpose: ConsentPurpose; categories: ConsentCategory[]; source: string; expiresAt?: Date | null },
  actor: Actor,
) {
  const live = await liveConsent(db, input.customerId, input.recipientType, input.recipientId, input.purpose);
  if (live) return live;
  const [row] = await db
    .insert(networkConsents)
    .values({ customerId: input.customerId, recipientType: input.recipientType, recipientId: input.recipientId, purpose: input.purpose, categories: [...new Set(input.categories)], consentVersion: CONSENT_VERSION, source: input.source, expiresAt: input.expiresAt ?? null })
    .returning();
  await db.insert(networkConsentEvents).values({ consentId: row!.id, event: "granted", actorType: actor.type, actorId: actor.id, requestId: actor.requestId ?? null });
  return row!;
}

export async function liveConsent(db: Executor, customerId: string, recipientType: "shop" | "partner", recipientId: string, purpose: ConsentPurpose) {
  const [row] = await db
    .select()
    .from(networkConsents)
    .where(and(eq(networkConsents.customerId, customerId), eq(networkConsents.recipientType, recipientType), eq(networkConsents.recipientId, recipientId), eq(networkConsents.purpose, purpose), eq(networkConsents.status, "granted")))
    .limit(1);
  if (row && row.expiresAt && row.expiresAt.getTime() <= Date.now()) {
    await db.update(networkConsents).set({ status: "expired" }).where(and(eq(networkConsents.id, row.id), eq(networkConsents.status, "granted")));
    await db.insert(networkConsentEvents).values({ consentId: row.id, event: "expired", actorType: "system", actorId: null });
    return null;
  }
  return row ?? null;
}

/** Revokes the live consent, or records a revocation when none was ever granted (a customer added by a merchant). */
export async function revokeConsent(db: Executor, input: { customerId: string; recipientType: "shop" | "partner"; recipientId: string; purpose: ConsentPurpose; categories: ConsentCategory[] }, actor: Actor) {
  const live = await liveConsent(db, input.customerId, input.recipientType, input.recipientId, input.purpose);
  if (live) {
    const [row] = await db.update(networkConsents).set({ status: "revoked", revokedAt: new Date() }).where(and(eq(networkConsents.id, live.id), eq(networkConsents.status, "granted"))).returning();
    if (row) await db.insert(networkConsentEvents).values({ consentId: row.id, event: "revoked", actorType: actor.type, actorId: actor.id, requestId: actor.requestId ?? null });
    return row ?? live;
  }
  const [row] = await db
    .insert(networkConsents)
    .values({ customerId: input.customerId, recipientType: input.recipientType, recipientId: input.recipientId, purpose: input.purpose, categories: input.categories, status: "revoked", consentVersion: CONSENT_VERSION, source: "revocation_without_grant", revokedAt: new Date() })
    .returning();
  await db.insert(networkConsentEvents).values({ consentId: row!.id, event: "revoked", actorType: actor.type, actorId: actor.id, requestId: actor.requestId ?? null });
  return row!;
}

/**
 * True when the customer behind `phone` has withdrawn contact sharing from
 * this shop and not granted it again (the newest decision wins). Used at send
 * time by the notification worker.
 */
export async function contactRevoked(db: Executor, phone: string, shopId: string): Promise<boolean> {
  const rows = await db
    .select({ status: networkConsents.status, categories: networkConsents.categories, at: networkConsents.grantedAt })
    .from(networkConsents)
    .innerJoin(customers, eq(customers.id, networkConsents.customerId))
    .where(and(eq(customers.phone, phone), eq(networkConsents.recipientType, "shop"), eq(networkConsents.recipientId, shopId), inArray(networkConsents.status, ["granted", "revoked"])))
    .orderBy(desc(networkConsents.grantedAt))
    .limit(5);
  const latest = rows.find((r) => r.categories.includes("contact_sharing"));
  return latest?.status === "revoked";
}
