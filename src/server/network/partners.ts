import "server-only";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { and, asc, desc, eq, gt, inArray, isNull, lt, sql } from "drizzle-orm";
import type { Db, Executor } from "../db/client";
import {
  customerAccounts,
  ledgerTransactions,
  merchantPartnerInstallations,
  merchants,
  networkConsents,
  partnerAccessTokens,
  partnerApps,
  partnerStatusEvents,
  shops,
  users,
  webhooks,
} from "../db/schema";
import { AppError } from "../errors";
import type { Actor, MerchantContext } from "../auth/context";
import { loadMerchantContext, requireActiveShop, requirePermission } from "../auth/context";
import { authorizeAdmin, requireAdminPermission } from "../admin/core";
import { isEnabled } from "../admin/flags";
import { consume } from "../resilience/rate-limit";
import { encryptAtRest, randomToken, sha256 } from "../secret";
import { writeAudit } from "../domain/audit";
import { createShopForOwner } from "../domain/shops";
import { createCustomer } from "../domain/customers";
import { postCredit, recordPayment } from "../domain/ledger";
import { validateWebhookUrl } from "../webhooks/engine";
import { logAccess } from "./access";
import { FORBIDDEN_SCOPES, PARTNER_SCOPES, PARTNER_TRANSITIONS, SECURITY_REVIEW_ITEMS, type PartnerLifecycle, type PartnerScope } from "./model";

/**
 * Partner ecosystem (Phase 19 §20–§23, §40–§44, §48, §57–§61, §70–§71).
 *
 * - A partner applies; KREDI reviews (applied → review → approved → sandbox →
 *   active), with a written security review before production.
 * - Scopes are READ ONLY (+ webhook delivery). There is no partner write scope:
 *   POS sales, payments and accounting changes go through the merchant's own
 *   key and KREDI's domain services, never a partner token.
 * - A merchant installs a partner on ONE shop with a subset of the partner's
 *   scopes. Sandbox partners only reach synthetic sandbox shops; production
 *   partners never reach them.
 * - The partner exchanges client credentials for a 1-hour token bound to one
 *   installation. Revoking an installation, suspending a partner or rotating
 *   its secret revokes its tokens immediately.
 * - Every partner read is logged in network_access_log. Customer phone numbers,
 *   balances, notes and limits are never returned.
 */
export const TOKEN_TTL_MS = 3_600_000;
export const PARTNER_LIMITS = { tokenPerClientPerMin: 30, apiPerTokenPerMin: 120 } as const;
const TOKEN_RE = /^kr_pt_[A-Za-z0-9_-]{40,64}$/;

const sameSecret = (a: string, b: string) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

// ---------------------------------------------------------------- application and review

export async function applyPartner(
  db: Db,
  actor: Actor,
  input: { name: string; organizationName: string; businessPurpose: string; technicalContact: string; securityContact: string; incidentContact: string; dataRequirements: string; retentionDays: number; requestedScopes: string[] },
) {
  if (!(await isEnabled(db, "partner_platform"))) throw new AppError("FORBIDDEN", { reason: "feature_disabled", flag: "partner_platform" });
  const r = await consume(db, `pa:${actor.userId}`, 3, 86_400);
  if (!r.allowed) throw new AppError("RATE_LIMITED", { retryAfterSec: r.retryAfterSec });
  const bad = input.requestedScopes.filter((s) => !(PARTNER_SCOPES as readonly string[]).includes(s));
  if (bad.length) throw new AppError("VALIDATION", { fields: { requestedScopes: (FORBIDDEN_SCOPES as readonly string[]).some((f) => bad.includes(f)) ? "forbidden_scope" : "unknown_scope" } });
  const [row] = await db
    .insert(partnerApps)
    .values({
      name: input.name.trim(),
      clientId: `kp_${randomToken(12)}`,
      // No usable secret until approval: this hash matches nothing.
      clientSecretHash: sha256(randomToken(32)),
      scopes: [],
      status: "active",
      createdBy: actor.userId,
      lifecycleStatus: "applied",
      environment: "sandbox",
      organizationName: input.organizationName.trim(),
      businessPurpose: input.businessPurpose.trim(),
      technicalContact: input.technicalContact.trim(),
      securityContact: input.securityContact.trim(),
      incidentContact: input.incidentContact.trim(),
      dataRequirements: input.dataRequirements.trim(),
      retentionDays: input.retentionDays,
      requestedScopes: [...new Set(input.requestedScopes)],
    })
    .returning({ id: partnerApps.id, clientId: partnerApps.clientId });
  await db.insert(partnerStatusEvents).values({ partnerAppId: row!.id, fromStatus: null, toStatus: "applied", actorId: actor.userId, reason: "application" });
  await writeAudit(db, { shopId: null, actorUserId: actor.userId, action: "network.partner_applied", entityType: "partner_app", entityId: row!.id, requestId: actor.requestId, metadata: { scopes: input.requestedScopes } });
  return { id: row!.id, clientId: row!.clientId, status: "applied" as const };
}

async function revokeTokensOf(db: Executor, where: { partnerAppId?: string; installationId?: string }) {
  await db
    .update(partnerAccessTokens)
    .set({ revokedAt: new Date() })
    .where(and(isNull(partnerAccessTokens.revokedAt), where.partnerAppId ? eq(partnerAccessTokens.partnerAppId, where.partnerAppId) : eq(partnerAccessTokens.installationId, where.installationId!)));
}

/**
 * Admin review (network.manage + step-up). Moving to `sandbox` issues the
 * client secret (returned ONCE) and a synthetic sandbox shop installed with
 * the approved scopes. Moving to `active` requires every security review item
 * and switches the partner to production. Suspend / revoke kill all tokens.
 */
export async function reviewPartner(
  db: Db,
  admin: Actor,
  partnerId: string,
  input: { to: PartnerLifecycle; reason: string; approvedScopes?: string[]; securityReview?: Record<string, boolean> },
) {
  await authorizeAdmin(db, admin, "network.manage", { entityType: "partner_app", entityId: partnerId });
  if (!input.reason || input.reason.trim().length < 5) throw new AppError("VALIDATION", { fields: { reason: "required" } });
  const [p] = await db.select().from(partnerApps).where(eq(partnerApps.id, partnerId)).limit(1);
  if (!p) throw new AppError("NOT_FOUND");
  const from = p.lifecycleStatus;
  if (!PARTNER_TRANSITIONS[from].includes(input.to)) throw new AppError("INVALID_STATE", { from, to: input.to });
  if (p.createdBy === admin.userId && (input.to === "approved" || input.to === "active")) throw new AppError("FORBIDDEN", { reason: "self_approval" });
  const patch: Partial<typeof partnerApps.$inferInsert> = { lifecycleStatus: input.to, statusReason: input.reason.trim(), reviewedBy: admin.userId, reviewedAt: new Date(), updatedAt: new Date() };
  if (input.to === "approved") {
    const approved = [...new Set(input.approvedScopes ?? [])];
    if (approved.some((s) => !p.requestedScopes.includes(s) || !(PARTNER_SCOPES as readonly string[]).includes(s))) throw new AppError("VALIDATION", { fields: { approvedScopes: "not_requested_or_not_allowed" } });
    patch.scopes = approved;
  }
  if (input.to === "active") {
    const review = { ...p.securityReview, ...(input.securityReview ?? {}) };
    const missing = SECURITY_REVIEW_ITEMS.filter((i) => review[i] !== true);
    if (missing.length) throw new AppError("VALIDATION", { fields: { securityReview: `missing:${missing.join(",")}` } });
    patch.securityReview = review;
    patch.environment = "production";
  }
  let secret: string | null = null;
  if (input.to === "sandbox" && from === "approved") {
    secret = `kps_${randomToken(32)}`;
    patch.clientSecretHash = sha256(secret);
    patch.secretRotatedAt = new Date();
  }
  const out = await db.transaction(async (tx) => {
    await tx.update(partnerApps).set(patch).where(and(eq(partnerApps.id, partnerId), eq(partnerApps.lifecycleStatus, from)));
    await tx.insert(partnerStatusEvents).values({ partnerAppId: partnerId, fromStatus: from, toStatus: input.to, actorId: admin.userId, reason: input.reason.trim() });
    if (input.to === "suspended" || input.to === "revoked") await revokeTokensOf(tx, { partnerAppId: partnerId });
    if (input.to === "revoked") await tx.update(merchantPartnerInstallations).set({ status: "closed", revokedAt: new Date(), revokedBy: admin.userId }).where(and(eq(merchantPartnerInstallations.partnerAppId, partnerId), eq(merchantPartnerInstallations.status, "active")));
    await writeAudit(tx, { shopId: null, actorUserId: admin.userId, action: "network.partner_status_changed", entityType: "partner_app", entityId: partnerId, requestId: admin.requestId, metadata: { from, to: input.to, reason: input.reason.trim(), scopes: patch.scopes ?? p.scopes } });
    return { id: partnerId, status: input.to };
  });
  const sandbox = input.to === "sandbox" && from === "approved" ? await createSandboxWorld(db, partnerId) : null;
  return { ...out, clientId: p.clientId, ...(secret ? { clientSecret: secret, secretShownOnce: true } : {}), ...(sandbox ? { sandbox } : {}) };
}

/** New secret (shown once); every existing token is revoked. Admin (network.manage). */
export async function rotatePartnerSecret(db: Db, admin: Actor, partnerId: string) {
  await authorizeAdmin(db, admin, "network.manage", { entityType: "partner_app", entityId: partnerId });
  const secret = `kps_${randomToken(32)}`;
  const [row] = await db.update(partnerApps).set({ clientSecretHash: sha256(secret), secretRotatedAt: new Date(), updatedAt: new Date() }).where(and(eq(partnerApps.id, partnerId), inArray(partnerApps.lifecycleStatus, ["sandbox", "active", "suspended"]))).returning({ id: partnerApps.id });
  if (!row) throw new AppError("INVALID_STATE");
  await revokeTokensOf(db, { partnerAppId: partnerId });
  await writeAudit(db, { shopId: null, actorUserId: admin.userId, action: "network.partner_secret_rotated", entityType: "partner_app", entityId: partnerId, requestId: admin.requestId });
  return { id: partnerId, clientSecret: secret, secretShownOnce: true };
}

/**
 * Synthetic sandbox (§40–§41): a fake merchant and shop (is_sandbox), five
 * customers with numbers in the non-routable +212000 range (so they can never
 * be a real person's KREDI identity), credits and repayments posted through
 * the normal ledger services, and an installation with the approved scopes.
 */
export async function createSandboxWorld(db: Db, partnerId: string) {
  const [p] = await db.select().from(partnerApps).where(eq(partnerApps.id, partnerId)).limit(1);
  // 6 digits after +212000, never above 999 999 even with the five customer offsets.
  const seq = Math.floor(Math.random() * 800_000) + 100_000;
  const [owner] = await db.insert(users).values({ phone: `+212000${seq}`, name: "Sandbox Owner", locale: "fr" }).returning();
  const actor: Actor = { userId: owner!.id, phone: owner!.phone, name: owner!.name, locale: "fr", adminRole: null, sessionId: randomUUID(), requestId: randomUUID() };
  await createShopForOwner(db, actor, { shopName: `Sandbox · ${p!.name}`.slice(0, 60), ownerName: "Sandbox Owner", defaultCreditLimitMinor: null, notifyCustomers: false });
  const ctx = (await loadMerchantContext(db, actor))!;
  await db.update(shops).set({ isSandbox: true }).where(eq(shops.id, ctx.shop.id));
  for (let i = 0; i < 5; i++) {
    const a = await createCustomer(db, ctx, { name: `Client Test ${i + 1}`, phone: `+212000${seq + i + 1}`, notify: false, allowSimilar: true });
    await postCredit(db, ctx, a.id, { amountMinor: 10_000 * (i + 1), operationId: randomUUID(), overrideLimit: false, notify: false });
    if (i % 2 === 0) await recordPayment(db, ctx, a.id, { amountMinor: 5_000, method: "cash", operationId: randomUUID(), notify: false });
  }
  const [inst] = await db.insert(merchantPartnerInstallations).values({ merchantId: ctx.shop.merchantId, shopId: ctx.shop.id, partnerAppId: partnerId, scopes: p!.scopes, installedBy: actor.userId }).returning({ id: merchantPartnerInstallations.id });
  return { shopId: ctx.shop.id, installationId: inst!.id };
}

// ---------------------------------------------------------------- merchant: install / uninstall

export async function installPartner(db: Db, ctx: MerchantContext, input: { clientId: string; scopes: string[] }) {
  requireActiveShop(ctx);
  await requirePermission(db, ctx, "integrations.manage");
  if (!(await isEnabled(db, "partner_platform"))) throw new AppError("FORBIDDEN", { reason: "feature_disabled", flag: "partner_platform" });
  const [p] = await db.select().from(partnerApps).where(eq(partnerApps.clientId, input.clientId)).limit(1);
  // Unknown, unapproved or wrong-environment partners look the same.
  const fits = p && (ctx.shop.isSandbox ? ["sandbox", "active"].includes(p.lifecycleStatus) && p.environment === "sandbox" : p.lifecycleStatus === "active" && p.environment === "production");
  if (!p || !fits) throw new AppError("NOT_FOUND");
  const scopes = [...new Set(input.scopes)];
  if (!scopes.length || scopes.some((s) => !p.scopes.includes(s))) throw new AppError("VALIDATION", { fields: { scopes: "not_granted_to_partner" } });
  const [row] = await db
    .insert(merchantPartnerInstallations)
    .values({ merchantId: ctx.shop.merchantId, shopId: ctx.shop.id, partnerAppId: p.id, scopes, installedBy: ctx.userId })
    .onConflictDoNothing()
    .returning({ id: merchantPartnerInstallations.id });
  if (!row) throw new AppError("CONFLICT", { reason: "already_installed" });
  await writeAudit(db, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "network.partner_installed", entityType: "partner_installation", entityId: row.id, requestId: ctx.requestId, metadata: { partner: p.name, scopes } });
  return { id: row.id, partner: p.name, scopes };
}

export async function uninstallPartner(db: Db, ctx: MerchantContext, installationId: string) {
  await requirePermission(db, ctx, "integrations.manage");
  const [row] = await db
    .update(merchantPartnerInstallations)
    .set({ status: "closed", revokedAt: new Date(), revokedBy: ctx.userId })
    .where(and(eq(merchantPartnerInstallations.id, installationId), eq(merchantPartnerInstallations.shopId, ctx.shop.id), eq(merchantPartnerInstallations.status, "active")))
    .returning({ id: merchantPartnerInstallations.id });
  if (!row) throw new AppError("NOT_FOUND");
  await revokeTokensOf(db, { installationId });
  await db.update(webhooks).set({ status: "disabled", disabledAt: new Date() }).where(and(eq(webhooks.shopId, ctx.shop.id), sql`${webhooks.partnerAppId} = (select partner_app_id from merchant_partner_installations where id = ${installationId})`));
  await writeAudit(db, { shopId: ctx.shop.id, actorUserId: ctx.userId, action: "network.partner_uninstalled", entityType: "partner_installation", entityId: installationId, requestId: ctx.requestId });
  return { id: installationId, status: "revoked" as const };
}

export async function shopPartners(db: Executor, ctx: MerchantContext) {
  return db
    .select({ id: merchantPartnerInstallations.id, partner: partnerApps.name, organization: partnerApps.organizationName, scopes: merchantPartnerInstallations.scopes, status: merchantPartnerInstallations.status, since: merchantPartnerInstallations.createdAt })
    .from(merchantPartnerInstallations)
    .innerJoin(partnerApps, eq(partnerApps.id, merchantPartnerInstallations.partnerAppId))
    .where(eq(merchantPartnerInstallations.shopId, ctx.shop.id))
    .orderBy(desc(merchantPartnerInstallations.createdAt))
    .limit(50);
}

// ---------------------------------------------------------------- tokens and partner context

const unauthenticated = () => new AppError("UNAUTHENTICATED", { reason: "partner" });

/** client_credentials for one installation. Every failure is the same error (no partner/installation oracle). */
export async function issuePartnerToken(db: Db, input: { clientId: string; clientSecret: string; installationId: string }) {
  if (!(await isEnabled(db, "partner_platform"))) throw unauthenticated();
  const r = await consume(db, `pt:${input.clientId.slice(0, 40)}`, PARTNER_LIMITS.tokenPerClientPerMin, 60);
  if (!r.allowed) throw new AppError("RATE_LIMITED", { retryAfterSec: r.retryAfterSec });
  const [p] = await db.select().from(partnerApps).where(eq(partnerApps.clientId, input.clientId)).limit(1);
  if (!p || !["sandbox", "active"].includes(p.lifecycleStatus) || !sameSecret(p.clientSecretHash, sha256(input.clientSecret))) throw unauthenticated();
  const [inst] = await db
    .select({ id: merchantPartnerInstallations.id, scopes: merchantPartnerInstallations.scopes, shopId: merchantPartnerInstallations.shopId, isSandbox: shops.isSandbox, shopStatus: shops.status })
    .from(merchantPartnerInstallations)
    .innerJoin(shops, eq(shops.id, merchantPartnerInstallations.shopId))
    .where(and(eq(merchantPartnerInstallations.id, input.installationId), eq(merchantPartnerInstallations.partnerAppId, p.id), eq(merchantPartnerInstallations.status, "active")))
    .limit(1);
  if (!inst || inst.shopStatus !== "active" || inst.isSandbox !== (p.environment === "sandbox")) throw unauthenticated();
  const scopes = inst.scopes.filter((s) => p.scopes.includes(s));
  const token = `kr_pt_${randomToken(36)}`;
  const expiresAt = new Date(Date.now() + TOKEN_TTL_MS);
  await db.insert(partnerAccessTokens).values({ partnerAppId: p.id, installationId: inst.id, tokenHash: sha256(token), scopes, expiresAt });
  return { access_token: token, token_type: "Bearer", expires_in: TOKEN_TTL_MS / 1000, scope: scopes.join(" ") };
}

export interface PartnerContext {
  partnerAppId: string;
  partnerName: string;
  installationId: string;
  shopId: string;
  scopes: string[];
  tokenId: string;
}

/** Resolves `Authorization: Bearer kr_pt_…` and checks the scope. Re-checks partner, installation and shop on EVERY call. */
export async function partnerFromRequest(db: Db, req: Request, scope: PartnerScope, requestId: string): Promise<PartnerContext> {
  if (!(await isEnabled(db, "partner_platform"))) throw unauthenticated();
  const token = /^Bearer (\S+)$/.exec(req.headers.get("authorization") ?? "")?.[1];
  if (!token || !TOKEN_RE.test(token)) throw unauthenticated();
  const [row] = await db
    .select({ t: partnerAccessTokens, p: { id: partnerApps.id, name: partnerApps.name, status: partnerApps.lifecycleStatus, scopes: partnerApps.scopes }, inst: { status: merchantPartnerInstallations.status, shopId: merchantPartnerInstallations.shopId, scopes: merchantPartnerInstallations.scopes }, shopStatus: shops.status, merchantStatus: merchants.status })
    .from(partnerAccessTokens)
    .innerJoin(partnerApps, eq(partnerApps.id, partnerAccessTokens.partnerAppId))
    .innerJoin(merchantPartnerInstallations, eq(merchantPartnerInstallations.id, partnerAccessTokens.installationId))
    .innerJoin(shops, eq(shops.id, merchantPartnerInstallations.shopId))
    .innerJoin(merchants, eq(merchants.id, shops.merchantId))
    .where(and(eq(partnerAccessTokens.tokenHash, sha256(token)), isNull(partnerAccessTokens.revokedAt), gt(partnerAccessTokens.expiresAt, new Date())))
    .limit(1);
  if (!row || !["sandbox", "active"].includes(row.p.status) || row.inst.status !== "active" || row.shopStatus !== "active" || !["active", "restricted"].includes(row.merchantStatus)) throw unauthenticated();
  // Effective scopes = token ∩ installation now ∩ partner now (a narrowed installation narrows live tokens).
  const scopes = row.t.scopes.filter((s) => row.inst.scopes.includes(s) && row.p.scopes.includes(s));
  if (!scopes.includes(scope)) {
    await writeAudit(db, { shopId: row.inst.shopId, actorUserId: null, action: "network.partner_denied", entityType: "partner_app", entityId: row.p.id, requestId, metadata: { scope, reason: "scope" } });
    throw new AppError("FORBIDDEN", { reason: "partner_scope", scope });
  }
  const lim = await consume(db, `ptk:${row.t.id}`, PARTNER_LIMITS.apiPerTokenPerMin, 60);
  if (!lim.allowed) throw new AppError("RATE_LIMITED", { retryAfterSec: lim.retryAfterSec });
  await db.update(partnerAccessTokens).set({ lastUsedAt: new Date() }).where(eq(partnerAccessTokens.id, row.t.id));
  return { partnerAppId: row.p.id, partnerName: row.p.name, installationId: row.t.installationId, shopId: row.inst.shopId!, scopes, tokenId: row.t.id };
}

// ---------------------------------------------------------------- partner API (read-only, minimal fields)

/** Customers who withdrew sharing from this shop are invisible to its partners. */
const notRevoked = (shopId: string) =>
  sql`not exists (select 1 from ${networkConsents} nc where nc.customer_id = ${customerAccounts.customerId} and nc.recipient_type = 'shop' and nc.recipient_id = ${shopId} and nc.status = 'revoked'
        and not exists (select 1 from ${networkConsents} g where g.customer_id = nc.customer_id and g.recipient_type = 'shop' and g.recipient_id = nc.recipient_id and g.status = 'granted' and g.granted_at > nc.granted_at))`;

export async function partnerShop(db: Db, p: PartnerContext, requestId: string) {
  const [s] = await db.select({ id: shops.id, name: shops.name, area: shops.addressArea, timezone: shops.timezone, currency: shops.currency, sandbox: shops.isSandbox }).from(shops).where(eq(shops.id, p.shopId)).limit(1);
  await logAccess(db, { actorType: "partner", partnerAppId: p.partnerAppId, shopId: p.shopId, resource: "shop", purpose: "partner_api", scope: "shop:read", requestId });
  return s!;
}

export async function partnerCustomers(db: Db, p: PartnerContext, opts: { after?: string; limit?: number }, requestId: string) {
  const limit = Math.min(Math.max(1, opts.limit ?? 50), 100);
  const rows = await db
    .select({ id: customerAccounts.id, displayName: customerAccounts.displayName, status: customerAccounts.status, createdAt: customerAccounts.createdAt })
    .from(customerAccounts)
    .where(and(eq(customerAccounts.shopId, p.shopId), notRevoked(p.shopId), opts.after ? gt(customerAccounts.id, opts.after) : undefined))
    .orderBy(asc(customerAccounts.id))
    .limit(limit);
  await logAccess(db, { actorType: "partner", partnerAppId: p.partnerAppId, shopId: p.shopId, resource: "customer_accounts", resourceCount: rows.length, purpose: "partner_api", scope: "customer:read", requestId });
  return { items: rows, next: rows.length === limit ? rows.at(-1)!.id : null };
}

export async function partnerTransactions(db: Db, p: PartnerContext, opts: { since?: string; after?: string; limit?: number }, requestId: string) {
  const limit = Math.min(Math.max(1, opts.limit ?? 100), 200);
  const since = opts.since ? new Date(opts.since) : new Date(Date.now() - 30 * 86_400_000);
  if (Number.isNaN(since.getTime())) throw new AppError("VALIDATION", { fields: { since: "invalid" } });
  const rows = await db
    .select({ id: ledgerTransactions.id, accountId: ledgerTransactions.accountId, type: ledgerTransactions.type, amountMinor: ledgerTransactions.amountMinor, currency: ledgerTransactions.currency, reference: ledgerTransactions.reference, reversesTransactionId: ledgerTransactions.reversesTransactionId, createdAt: ledgerTransactions.createdAt })
    .from(ledgerTransactions)
    .innerJoin(customerAccounts, eq(customerAccounts.id, ledgerTransactions.accountId))
    .where(and(eq(ledgerTransactions.shopId, p.shopId), gt(ledgerTransactions.createdAt, since), notRevoked(p.shopId), opts.after ? gt(ledgerTransactions.id, opts.after) : undefined))
    .orderBy(asc(ledgerTransactions.id))
    .limit(limit);
  await logAccess(db, { actorType: "partner", partnerAppId: p.partnerAppId, shopId: p.shopId, resource: "ledger_transactions", resourceCount: rows.length, purpose: "partner_api", scope: "transaction:read", requestId });
  return { items: rows, next: rows.length === limit ? rows.at(-1)!.id : null };
}

export async function partnerReport(db: Db, p: PartnerContext, requestId: string) {
  const rows = (
    (await db.execute(sql`
      select to_char(date_trunc('day', created_at), 'YYYY-MM-DD') as day, type::text as type, count(*)::int as n, sum(amount_minor)::bigint as "totalMinor"
      from ledger_transactions where shop_id = ${p.shopId} and created_at > now() - interval '30 days' and type in ('credit','payment')
      group by 1, 2 order by 1, 2`)) as unknown as { rows: { day: string; type: string; n: number; totalMinor: string }[] }
  ).rows.map((r) => ({ ...r, totalMinor: Number(r.totalMinor) }));
  await logAccess(db, { actorType: "partner", partnerAppId: p.partnerAppId, shopId: p.shopId, resource: "daily_totals", resourceCount: rows.length, purpose: "partner_api", scope: "report:read", requestId });
  return { currency: "MAD", days: 30, items: rows };
}

/** A partner registers ONE webhook for its installation's shop; it receives ids only (minimal payload). */
export async function partnerCreateWebhook(db: Db, p: PartnerContext, input: { url: string; events: string[] }) {
  const v = validateWebhookUrl(input.url);
  if (!v.ok) throw new AppError("VALIDATION", { fields: { url: v.reason } });
  const [shop] = await db.select({ merchantId: shops.merchantId }).from(shops).where(eq(shops.id, p.shopId)).limit(1);
  const [inst] = await db.select({ installedBy: merchantPartnerInstallations.installedBy }).from(merchantPartnerInstallations).where(eq(merchantPartnerInstallations.id, p.installationId)).limit(1);
  const existing = await db.select({ id: webhooks.id }).from(webhooks).where(and(eq(webhooks.shopId, p.shopId), eq(webhooks.partnerAppId, p.partnerAppId), sql`${webhooks.status} <> 'disabled'`));
  if (existing.length) throw new AppError("CONFLICT", { reason: "webhook_exists" });
  const secret = `whsec_${randomToken(32)}`;
  const [row] = await db
    .insert(webhooks)
    .values({ merchantId: shop!.merchantId, shopId: p.shopId, partnerAppId: p.partnerAppId, url: v.url.toString(), secretCiphertext: encryptAtRest(secret), events: input.events.length ? [...new Set(input.events)] : ["*"], createdBy: inst!.installedBy })
    .returning({ id: webhooks.id });
  await writeAudit(db, { shopId: p.shopId, actorUserId: null, action: "network.partner_webhook_created", entityType: "webhook", entityId: row!.id, metadata: { partner: p.partnerName, host: v.url.host } });
  return { id: row!.id, secret, secretShownOnce: true };
}

// ---------------------------------------------------------------- admin overview

export async function partnersOverview(db: Db, actor: Actor) {
  requireAdminPermission(actor, "network.view");
  const rows = await db.select().from(partnerApps).orderBy(desc(partnerApps.createdAt)).limit(200);
  const usage = await db.execute(sql`
    select partner_app_id as "partnerId", count(*)::int as calls, sum(resource_count)::int as rows
    from network_access_log where actor_type = 'partner' and created_at > now() - interval '7 days' group by 1`) as unknown as { rows: { partnerId: string; calls: number; rows: number }[] };
  const denied = await db.execute(sql`
    select entity_id as "partnerId", count(*)::int as n from audit_logs where action = 'network.partner_denied' and created_at > now() - interval '7 days' group by 1`) as unknown as { rows: { partnerId: string; n: number }[] };
  return rows.map(({ clientSecretHash: _s, ...p }) => ({
    ...p,
    usage7d: usage.rows.find((u) => u.partnerId === p.id) ?? { calls: 0, rows: 0 },
    scopeDenials7d: denied.rows.find((d) => d.partnerId === p.id)?.n ?? 0,
  }));
}

/** Expired partner tokens are deleted (job); revoked ones are kept 30 days for investigation. */
export async function purgePartnerTokens(db: Db) {
  const r = await db.delete(partnerAccessTokens).where(lt(partnerAccessTokens.expiresAt, new Date(Date.now() - 30 * 86_400_000))).returning({ id: partnerAccessTokens.id });
  return r.length;
}

