import "server-only";
import { sql } from "drizzle-orm";
import type { Db } from "../db/client";
import type { Actor } from "../auth/context";
import { requireAdminPermission } from "../admin/core";

/**
 * Network analytics (Phase 19 §51). Counts only — no relationship, customer,
 * balance or merchant-level financial metric ever appears here, so the
 * analytics cannot be used to rebuild who is connected to whom.
 * Counts below 5 are shown as "<5" (small-cell suppression).
 */
const suppress = (n: number) => (n > 0 && n < 5 ? "<5" : n);

export async function networkMetrics(db: Db, actor: Actor) {
  requireAdminPermission(actor, "network.view");
  const one = async (q: ReturnType<typeof sql>) => Number(((await db.execute(q)) as unknown as { rows: { n: number }[] }).rows[0]?.n ?? 0);
  const [members, publicProfiles, connections30, revoked30, invitations30, consentsGranted30, consentsRevoked30, partnersActive, partnerCalls7, directoryDenied7, connectRejected7] = await Promise.all([
    one(sql`select count(*)::int n from network_memberships where status = 'active'`),
    one(sql`select count(*)::int n from shop_public_profiles where is_public`),
    one(sql`select count(*)::int n from network_connections where status = 'accepted' and requested_at > now() - interval '30 days'`),
    one(sql`select count(*)::int n from network_connections where status = 'revoked' and revoked_at > now() - interval '30 days'`),
    one(sql`select count(*)::int n from network_invitations where created_at > now() - interval '30 days'`),
    one(sql`select count(*)::int n from network_consent_events where event = 'granted' and created_at > now() - interval '30 days'`),
    one(sql`select count(*)::int n from network_consent_events where event = 'revoked' and created_at > now() - interval '30 days'`),
    one(sql`select count(*)::int n from partner_apps where lifecycle_status = 'active'`),
    one(sql`select count(*)::int n from network_access_log where actor_type = 'partner' and created_at > now() - interval '7 days'`),
    one(sql`select coalesce(sum(count), 0)::int n from rate_limit_counters where bucket like 'dir:%' and count > 30 and window_start > now() - interval '7 days'`),
    one(sql`select count(*)::int n from audit_logs where action = 'network.invitation_rejected' and created_at > now() - interval '7 days'`),
  ]);
  return {
    generatedAt: new Date().toISOString(),
    merchants: { activeMembers: members, publicProfiles },
    customers: { connections30d: suppress(connections30), revoked30d: suppress(revoked30), consentsGranted30d: suppress(consentsGranted30), consentsRevoked30d: suppress(consentsRevoked30) },
    platform: { invitations30d: invitations30, partnersActive, partnerApiCalls7d: partnerCalls7 },
    abuse: { directoryRateLimitedRequests7d: directoryDenied7, rejectedConnectAttempts7d: connectRejected7 },
  };
}
