import "server-only";
import type { Executor } from "../db/client";
import { networkAccessLog } from "../db/schema";

/**
 * Network privacy access log (Phase 19 §36). One append-only row per access
 * to shared data: who, which shop/customer, which resource, how many rows,
 * why (purpose), under which scope or consent. Never the content itself.
 */
export async function logAccess(
  db: Executor,
  e: {
    actorType: "user" | "customer" | "partner" | "admin" | "system";
    actorId?: string | null;
    partnerAppId?: string | null;
    shopId?: string | null;
    customerId?: string | null;
    resource: string;
    resourceCount?: number;
    purpose: string;
    scope?: string | null;
    consentId?: string | null;
    requestId?: string | null;
  },
) {
  await db.insert(networkAccessLog).values({
    actorType: e.actorType,
    actorId: e.actorId ?? null,
    partnerAppId: e.partnerAppId ?? null,
    shopId: e.shopId ?? null,
    customerId: e.customerId ?? null,
    resource: e.resource,
    resourceCount: e.resourceCount ?? 1,
    purpose: e.purpose,
    scope: e.scope ?? null,
    consentId: e.consentId ?? null,
    requestId: e.requestId ?? null,
  });
}
