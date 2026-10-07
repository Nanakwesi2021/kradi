import "server-only";
import { and, desc, eq, gt, inArray, lt, sql } from "drizzle-orm";
import type { Db, Executor } from "../db/client";
import { customerAccounts, customers, merchants, networkConnections, networkConsentEvents, networkConsents, networkInvitations, networkAccessLog, networkMemberships, shops } from "../db/schema";
import { AppError, isUniqueViolation } from "../errors";
import type { Actor, MerchantContext } from "../auth/context";
import { requireActiveShop, requirePermission } from "../auth/context";
import { isEnabled, requireFlag } from "../admin/flags";
import { consume } from "../resilience/rate-limit";
import { randomToken, sha256 } from "../secret";
import { writeAudit } from "../domain/audit";
import { emit } from "../domain/events";
import { foldName } from "@/lib/search";
import { logAccess } from "./access";
import { grantConsent, revokeConsent } from "./consent";
import type { ConsentCategory } from "./model";

/**
 * Customer ↔ shop connections through the network (Phase 19 §10, §14–§16, §18).
 *
 *   merchant issues a connect QR/link (single-use, 10 min; or a counter poster, 30 days)
 *     → customer opens it in their own OTP-verified session
 *     → sees exactly what the shop will receive (name they choose + phone for receipts)
 *     → confirms → consent (identity + contact) + connection + a NEW empty account
 *
 * What never moves: balances, history, notes or names from any other shop.
 * Scanning alone grants nothing: the customer must confirm in their session.
 * Every failure looks the same (NETWORK_INVITATION_INVALID): no oracle about
 * whether a token, shop or connection exists.
 */
const QR_PREFIX = "kredi:n:";
const SHARED: ConsentCategory[] = ["identity_sharing", "contact_sharing"];
export const INVITATION_LIMITS = { perShopPerHour: 60, previewsPerUserPer10Min: 20, singleTtlMs: 10 * 60_000, posterTtlMs: 30 * 86_400_000, posterMaxUses: 200 } as const;

const invalid = () => new AppError("NETWORK_INVITATION_INVALID");

async function requireNetworkShop(db: Executor, shopId: string) {
  await requireFlag(db, "network_connections", shopId);
  const [m] = await db.select({ status: networkMemberships.status }).from(networkMemberships).where(eq(networkMemberships.shopId, shopId)).limit(1);
  if (m?.status !== "active") throw new AppError("FORBIDDEN", { reason: "network_membership_required" });
}

export async function issueConnectInvitation(db: Db, ctx: MerchantContext, input: { mode: "single" | "poster" }) {
  requireActiveShop(ctx);
  await requirePermission(db, ctx, "customer.create");
  await requireNetworkShop(db, ctx.shop.id);
  const r = await consume(db, `ni:${ctx.shop.id}`, INVITATION_LIMITS.perShopPerHour, 3600);
  if (!r.allowed) throw new AppError("RATE_LIMITED", { retryAfterSec: r.retryAfterSec });
  const token = randomToken(24);
  const poster = input.mode === "poster";
  const expiresAt = new Date(Date.now() + (poster ? INVITATION_LIMITS.posterTtlMs : INVITATION_LIMITS.singleTtlMs));
  const [inv] = await db
    .insert(networkInvitations)
    .values({ kind: "customer_connect", issuerMerchantId: ctx.shop.merchantId, issuerShopId: ctx.shop.id, tokenHash: sha256(token), scope: SHARED, purpose: "connect_merchant", maxUses: poster ? INVITATION_LIMITS.posterMaxUses : 1, expiresAt, createdBy: ctx.userId })
    .returning({ id: networkInvitations.id });
  await writeAudit(db, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "network.invitation_created", entityType: "network_invitation", entityId: inv!.id, requestId: ctx.requestId, metadata: { mode: input.mode, expiresAt: expiresAt.toISOString() } });
  return { id: inv!.id, payload: `${QR_PREFIX}${token}`, link: `/connect?t=${token}`, expiresAt: expiresAt.toISOString(), maxUses: poster ? INVITATION_LIMITS.posterMaxUses : 1 };
}

export async function revokeInvitation(db: Db, ctx: MerchantContext, id: string) {
  await requirePermission(db, ctx, "customer.create");
  const [row] = await db.update(networkInvitations).set({ status: "revoked" }).where(and(eq(networkInvitations.id, id), eq(networkInvitations.issuerShopId, ctx.shop.id), eq(networkInvitations.status, "active"))).returning({ id: networkInvitations.id });
  if (!row) throw new AppError("NOT_FOUND");
  await writeAudit(db, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "network.invitation_revoked", entityType: "network_invitation", entityId: id, requestId: ctx.requestId });
  return { id, status: "revoked" as const };
}

const tokenOf = (raw: string) => {
  const t = raw.startsWith(QR_PREFIX) ? raw.slice(QR_PREFIX.length) : raw;
  return /^[A-Za-z0-9_-]{20,64}$/.test(t) ? t : null;
};

/** Valid invitation + its shop, or null. Every reason for null is reported the same way. */
async function usableInvitation(db: Executor, raw: string, forUpdate = false) {
  const token = tokenOf(raw);
  if (!token) return null;
  const q = db
    .select({ inv: networkInvitations, shop: { id: shops.id, name: shops.name, area: shops.addressArea, status: shops.status, merchantId: shops.merchantId, defaultLimit: shops.defaultCreditLimitMinor, isSandbox: shops.isSandbox }, merchantStatus: merchants.status })
    .from(networkInvitations)
    .innerJoin(shops, eq(shops.id, networkInvitations.issuerShopId))
    .innerJoin(merchants, eq(merchants.id, shops.merchantId))
    .where(and(eq(networkInvitations.tokenHash, sha256(token)), eq(networkInvitations.kind, "customer_connect")))
    .limit(1);
  const [row] = forUpdate ? await q.for("update", { of: networkInvitations }) : await q;
  if (!row) return null;
  const { inv, shop, merchantStatus } = row;
  if (inv.status !== "active" || inv.uses >= inv.maxUses || inv.expiresAt.getTime() <= Date.now()) return null;
  if (shop.status !== "active" || merchantStatus !== "active") return null;
  if (!(await isEnabled(db, "network_connections", shop.id))) return null;
  const [m] = await db.select({ status: networkMemberships.status }).from(networkMemberships).where(eq(networkMemberships.shopId, shop.id)).limit(1);
  if (m?.status !== "active") return null;
  return { inv, shop };
}

async function probeGuard(db: Db, actor: Actor) {
  const r = await consume(db, `np:${actor.userId}`, INVITATION_LIMITS.previewsPerUserPer10Min, 600);
  if (!r.allowed) throw new AppError("RATE_LIMITED", { retryAfterSec: r.retryAfterSec });
}

async function rejected(db: Db, actor: Actor) {
  await writeAudit(db, { shopId: null, actorUserId: actor.userId, action: "network.invitation_rejected", entityType: "network_invitation", entityId: null, requestId: actor.requestId });
  return invalid();
}

/** What the customer is about to share, and with whom. Read-only. */
export async function previewInvitation(db: Db, actor: Actor, raw: string) {
  await probeGuard(db, actor);
  const u = await usableInvitation(db, raw);
  if (!u) throw await rejected(db, actor);
  const [person] = await db.select({ id: customers.id }).from(customers).where(eq(customers.phone, actor.phone)).limit(1);
  const [existing] = person ? await db.select({ id: customerAccounts.id }).from(customerAccounts).where(and(eq(customerAccounts.shopId, u.shop.id), eq(customerAccounts.customerId, person.id))).limit(1) : [];
  return {
    shop: { name: u.shop.name, area: u.shop.area },
    shares: SHARED,
    sharedFields: ["display_name_you_choose", "phone_number_for_receipts"],
    neverShared: ["balances_at_other_shops", "history_at_other_shops", "other_shops_names_for_you", "notes"],
    alreadyCustomer: Boolean(existing),
  };
}

/** Customer confirms. Idempotent per (customer, shop): a second confirm returns the same connection. */
export async function acceptInvitation(db: Db, actor: Actor, raw: string, input: { displayName: string }) {
  await probeGuard(db, actor);
  const name = input.displayName.trim().replace(/\s+/g, " ");
  if (name.length < 2 || name.length > 60) throw new AppError("VALIDATION", { fields: { displayName: "length" } });
  // Re-confirming the same invitation (double tap, retried request) returns the person's connection,
  // even after a single-use token is spent. Nobody else can use a spent token.
  const token = tokenOf(raw);
  if (token) {
    const [prior] = await db
      .select({ c: networkConnections })
      .from(networkConnections)
      .innerJoin(networkInvitations, eq(networkInvitations.id, networkConnections.invitationId))
      .innerJoin(customers, eq(customers.id, networkConnections.customerId))
      .where(and(eq(networkInvitations.tokenHash, sha256(token)), eq(customers.phone, actor.phone), inArray(networkConnections.status, ["requested", "pending", "accepted"])))
      .limit(1);
    if (prior) return { id: prior.c.id, status: prior.c.status, accountId: prior.c.accountId, created: false };
  }
  const result = await db.transaction(async (tx) => {
    const u = await usableInvitation(tx, raw, true);
    if (!u) return null;
    const [person] = await tx.insert(customers).values({ phone: actor.phone, preferredLocale: actor.locale }).onConflictDoUpdate({ target: customers.phone, set: { phone: sql`excluded.phone` } }).returning({ id: customers.id });
    const customerId = person!.id;
    const [live] = await tx.select().from(networkConnections).where(and(eq(networkConnections.customerId, customerId), eq(networkConnections.shopId, u.shop.id), inArray(networkConnections.status, ["requested", "pending", "accepted"]))).limit(1);
    if (live) return { connection: live, created: false, shopId: u.shop.id, customerId };
    let [account] = await tx.select({ id: customerAccounts.id }).from(customerAccounts).where(and(eq(customerAccounts.shopId, u.shop.id), eq(customerAccounts.customerId, customerId))).limit(1);
    if (!account) {
      [account] = await tx
        .insert(customerAccounts)
        .values({ shopId: u.shop.id, customerId, displayName: name, nameSearch: foldName(name), creditLimitMinor: u.shop.defaultLimit, createdBy: u.inv.createdBy })
        .returning({ id: customerAccounts.id });
    }
    const consent = await grantConsent(tx, { customerId, recipientType: "shop", recipientId: u.shop.id, purpose: "connect_merchant", categories: SHARED, source: raw.startsWith(QR_PREFIX) ? "qr" : "link" }, { type: "customer", id: actor.userId, requestId: actor.requestId });
    const [conn] = await tx
      .insert(networkConnections)
      .values({ customerId, shopId: u.shop.id, accountId: account!.id, status: "accepted", initiator: "customer", invitationId: u.inv.id, consentId: consent.id, purpose: "connect_merchant", scope: SHARED, decidedAt: new Date() })
      .returning();
    const uses = u.inv.uses + 1;
    await tx.update(networkInvitations).set({ uses, status: uses >= u.inv.maxUses ? "used" : "active" }).where(eq(networkInvitations.id, u.inv.id));
    await emit(tx, { shopId: u.shop.id, type: "NetworkConnectionCreated", aggregateType: "customer_account", aggregateId: account!.id, payload: { accountId: account!.id, status: "accepted" } });
    await writeAudit(tx, { shopId: u.shop.id, actorUserId: actor.userId, action: "network.connection_created", entityType: "network_connection", entityId: conn!.id, requestId: actor.requestId, metadata: { accountId: account!.id, consentId: consent.id, invitationId: u.inv.id } });
    await logAccess(tx, { actorType: "customer", actorId: actor.userId, shopId: u.shop.id, customerId, resource: "identity+contact", purpose: "connect_merchant", consentId: consent.id, requestId: actor.requestId });
    return { connection: conn!, created: true, shopId: u.shop.id, customerId };
  }).catch((e) => {
    if (isUniqueViolation(e)) return "race" as const;
    throw e;
  });
  if (result === "race") throw new AppError("CONFLICT", { reason: "try_again" });
  if (!result) throw await rejected(db, actor);
  return { id: result.connection.id, status: result.connection.status, accountId: result.connection.accountId, created: result.created };
}

/** The customer's network control centre: every shop they have an account with, what each receives, history. */
export async function myNetwork(db: Executor, actor: Actor) {
  const [person] = await db.select({ id: customers.id }).from(customers).where(eq(customers.phone, actor.phone)).limit(1);
  if (!person) return { shops: [], consentHistory: [], accessLog: [] };
  const accounts = await db
    .select({ accountId: customerAccounts.id, shopId: shops.id, shopName: shops.name, area: shops.addressArea, since: customerAccounts.createdAt })
    .from(customerAccounts)
    .innerJoin(shops, eq(shops.id, customerAccounts.shopId))
    .where(eq(customerAccounts.customerId, person.id));
  const conns = await db.select().from(networkConnections).where(eq(networkConnections.customerId, person.id)).orderBy(desc(networkConnections.requestedAt));
  const consents = await db.select().from(networkConsents).where(eq(networkConsents.customerId, person.id)).orderBy(desc(networkConsents.grantedAt));
  const events = consents.length
    ? await db.select().from(networkConsentEvents).where(inArray(networkConsentEvents.consentId, consents.map((c) => c.id))).orderBy(desc(networkConsentEvents.createdAt)).limit(100)
    : [];
  const access = await db.select({ at: networkAccessLog.createdAt, actorType: networkAccessLog.actorType, shopId: networkAccessLog.shopId, resource: networkAccessLog.resource, purpose: networkAccessLog.purpose, count: networkAccessLog.resourceCount }).from(networkAccessLog).where(eq(networkAccessLog.customerId, person.id)).orderBy(desc(networkAccessLog.createdAt)).limit(50);
  return {
    shops: accounts.map((a) => {
      const c = conns.find((x) => x.shopId === a.shopId);
      const latest = consents.find((x) => x.recipientType === "shop" && x.recipientId === a.shopId);
      return {
        shopId: a.shopId,
        shopName: a.shopName,
        area: a.area,
        since: a.since,
        how: c ? "network" : "added_by_shop",
        connectionStatus: c?.status ?? null,
        sharing: latest?.status === "revoked" ? "revoked" : latest?.status === "granted" ? "granted" : "default",
        categories: latest?.status === "granted" ? latest.categories : latest?.status === "revoked" ? [] : SHARED,
      };
    }),
    consentHistory: events.map((e) => ({ at: e.createdAt, event: e.event, consent: consents.find((c) => c.id === e.consentId)?.categories ?? [], shopId: consents.find((c) => c.id === e.consentId)?.recipientId ?? null })),
    accessLog: access,
  };
}

/**
 * The customer withdraws sharing from one shop: future messages from that shop
 * stop (checked at send time), the connection is revoked, the shop is told.
 * The account and its ledger stay exactly as they are — the merchant's record
 * of a debt is not the customer's to erase, and no financial history changes.
 */
export async function revokeShopSharing(db: Db, actor: Actor, shopId: string) {
  const [person] = await db.select({ id: customers.id }).from(customers).where(eq(customers.phone, actor.phone)).limit(1);
  const [account] = person ? await db.select({ id: customerAccounts.id }).from(customerAccounts).where(and(eq(customerAccounts.shopId, shopId), eq(customerAccounts.customerId, person.id))).limit(1) : [];
  if (!person || !account) throw new AppError("NOT_FOUND");
  return db.transaction(async (tx) => {
    const consent = await revokeConsent(tx, { customerId: person.id, recipientType: "shop", recipientId: shopId, purpose: "connect_merchant", categories: SHARED }, { type: "customer", id: actor.userId, requestId: actor.requestId });
    await tx
      .update(networkConnections)
      .set({ status: "revoked", revokedAt: new Date(), revokedBy: "customer" })
      .where(and(eq(networkConnections.customerId, person.id), eq(networkConnections.shopId, shopId), inArray(networkConnections.status, ["requested", "pending", "accepted"])));
    await emit(tx, { shopId, type: "NetworkConnectionRevoked", aggregateType: "customer_account", aggregateId: account.id, payload: { accountId: account.id, status: "revoked" } });
    await writeAudit(tx, { shopId, actorUserId: actor.userId, action: "network.sharing_revoked", entityType: "customer_account", entityId: account.id, requestId: actor.requestId, metadata: { consentId: consent.id } });
    return { shopId, sharing: "revoked" as const };
  });
}

/** Merchant view: connections made through the network to THIS shop only, with the name the customer chose. */
export async function shopConnections(db: Executor, ctx: MerchantContext) {
  await requirePermission(db, ctx, "customer.read");
  return db
    .select({ id: networkConnections.id, accountId: networkConnections.accountId, name: customerAccounts.displayName, status: networkConnections.status, requestedAt: networkConnections.requestedAt, revokedAt: networkConnections.revokedAt })
    .from(networkConnections)
    .leftJoin(customerAccounts, eq(customerAccounts.id, networkConnections.accountId))
    .where(eq(networkConnections.shopId, ctx.shop.id))
    .orderBy(desc(networkConnections.requestedAt))
    .limit(200);
}

export async function shopInvitations(db: Executor, ctx: MerchantContext) {
  return db
    .select({ id: networkInvitations.id, status: networkInvitations.status, uses: networkInvitations.uses, maxUses: networkInvitations.maxUses, expiresAt: networkInvitations.expiresAt, createdAt: networkInvitations.createdAt })
    .from(networkInvitations)
    .where(and(eq(networkInvitations.issuerShopId, ctx.shop.id), gt(networkInvitations.expiresAt, new Date(Date.now() - 7 * 86_400_000))))
    .orderBy(desc(networkInvitations.createdAt))
    .limit(50);
}

/** Housekeeping (job): mark expired invitations. */
export async function expireInvitations(db: Db) {
  const r = await db.update(networkInvitations).set({ status: "expired" }).where(and(eq(networkInvitations.status, "active"), lt(networkInvitations.expiresAt, new Date()))).returning({ id: networkInvitations.id });
  return r.length;
}
