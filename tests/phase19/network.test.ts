import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import {
  auditLogs,
  customerAccounts,
  domainEvents,
  ledgerTransactions,
  merchantReferrals,
  networkAccessLog,
  networkConnections,
  networkConsentEvents,
  networkConsents,
  notifications,
  partnerAccessTokens,
  shops,
  webhookDeliveries,
  webhooks,
} from "@/server/db/schema";
import { postCredit, recordPayment } from "@/server/domain/ledger";
import { enqueueNotification, processNotifications } from "@/server/domain/notifications";
import { enqueueWebhooksForEvent } from "@/server/webhooks/engine";
import { acceptInvitation, issueConnectInvitation, myNetwork, previewInvitation, revokeShopSharing, shopConnections } from "@/server/network/connections";
import { publicProfile, searchDirectory, setMembership, upsertProfile } from "@/server/network/directory";
import { applyPartner, installPartner, issuePartnerToken, reviewPartner, rotatePartnerSecret, uninstallPartner } from "@/server/network/partners";
import { customerExport, merchantExport } from "@/server/network/portability";
import { networkMetrics } from "@/server/network/analytics";
import { runAnomalyDetection } from "@/server/intelligence/anomalies";
import { loadMerchantContext } from "@/server/auth/context";
import { GET as partnerCustomersGet } from "@/app/api/partner/v1/customers/route";
import { GET as partnerTxGet } from "@/app/api/partner/v1/transactions/route";
import { POST as partnerTokenPost } from "@/app/api/partner/token/route";
import { POST as partnerWebhookPost } from "@/app/api/partner/v1/webhooks/route";
import { GET as directoryGet } from "@/app/api/network/directory/route";
import { GET as meNetworkGet } from "@/app/api/me/network/route";
import { POST as acceptPost } from "@/app/api/me/network/accept/route";
import { GET as merchantExportGet } from "@/app/api/m/export/route";
import { actorFor, adminSession, call, customerIn, freshDb, merchantWithShop, nextPhone, op, sessionCookieFor, staffOf } from "../helpers";
import { flag, moneyFingerprint } from "../phase12/world";

let db: Db;
beforeEach(async () => {
  db = await freshDb();
  await flag(db, "anomaly_detection", true);
});
afterEach(() => undefined);
const code = (p: Promise<unknown>) => p.then(() => "ok", (e: { code?: string }) => e.code ?? "error");
const dbError = (p: Promise<unknown>) => p.then(() => "ok", (e: { message?: string; cause?: { message?: string } }) => e.cause?.message ?? e.message ?? "error");
const credit = (amountMinor: number) => ({ amountMinor, operationId: op(), overrideLimit: false, notify: false });

/** A shop that joined the network, with connections enabled. */
async function networkShop(name: string) {
  const s = await merchantWithShop(db, name, 50_000);
  await flag(db, "network_connections", true);
  await setMembership(db, s.ctx, "active");
  return s;
}

// ---------------------------------------------------------------- connections, consent, QR

describe("customer connection through QR (§10, §14–§16)", () => {
  it("scan alone grants nothing; the customer confirms; a NEW empty account is created; nothing from other shops moves", async () => {
    const A = await networkShop("Shop A");
    const B = await networkShop("Shop B");
    const phone = nextPhone();
    const atA = await customerIn(db, A.ctx, { name: "Name Given By A", phone });
    await postCredit(db, A.ctx, atA.id, credit(30_000));
    const person = await actorFor(db, phone);
    const inv = await issueConnectInvitation(db, B.ctx, { mode: "single" });
    // Before confirmation, Shop B has no account, connection or consent for this person.
    const preview = await previewInvitation(db, person, inv.payload);
    expect(preview).toMatchObject({ shop: { name: "Shop B" }, alreadyCustomer: false, shares: ["identity_sharing", "contact_sharing"] });
    expect(await db.select().from(customerAccounts).where(eq(customerAccounts.shopId, B.ctx.shop.id))).toHaveLength(0);
    const r = await acceptInvitation(db, person, inv.payload, { displayName: "Fatima" });
    expect(r).toMatchObject({ status: "accepted", created: true });
    const [atB] = await db.select().from(customerAccounts).where(eq(customerAccounts.shopId, B.ctx.shop.id));
    expect(atB).toMatchObject({ displayName: "Fatima", balanceMinor: 0, notes: null });
    expect(await db.select().from(ledgerTransactions).where(eq(ledgerTransactions.shopId, B.ctx.shop.id))).toHaveLength(0);
    // Shop B sees only what the customer chose: its own row, nothing of Shop A.
    const conns = await shopConnections(db, B.ctx);
    expect(JSON.stringify(conns)).not.toMatch(/Name Given By A|30000/);
    const [consent] = await db.select().from(networkConsents).where(eq(networkConsents.recipientId, B.ctx.shop.id));
    expect(consent).toMatchObject({ status: "granted", purpose: "connect_merchant", categories: ["identity_sharing", "contact_sharing"], consentVersion: "network-consent/1", source: "qr" });
    expect((await db.select().from(networkAccessLog)).map((l) => l.resource)).toContain("identity+contact");
    expect((await db.select().from(domainEvents).where(eq(domainEvents.type, "NetworkConnectionCreated"))).length).toBe(1);
  });

  it("replay: a single-use QR works once; a second person, a re-scan or a stale token all get the same generic error", async () => {
    const B = await networkShop("Replay");
    const inv = await issueConnectInvitation(db, B.ctx, { mode: "single" });
    const p1 = await actorFor(db, nextPhone());
    const p2 = await actorFor(db, nextPhone());
    await acceptInvitation(db, p1, inv.payload, { displayName: "First" });
    // Same person again: idempotent (same connection, no second use).
    expect((await acceptInvitation(db, p1, inv.payload, { displayName: "First" })).created).toBe(false);
    expect(await code(acceptInvitation(db, p2, inv.payload, { displayName: "Second" }))).toBe("NETWORK_INVITATION_INVALID");
    expect(await code(previewInvitation(db, p2, "kredi:n:" + "x".repeat(32)))).toBe("NETWORK_INVITATION_INVALID");
    expect(await code(previewInvitation(db, p2, "garbage"))).toBe("NETWORK_INVITATION_INVALID");
    // Expired token: same error.
    const old = await issueConnectInvitation(db, B.ctx, { mode: "single" });
    await db.execute(sql`update network_invitations set expires_at = now() - interval '1 minute' where id = ${old.id}`);
    expect(await code(previewInvitation(db, p2, old.payload))).toBe("NETWORK_INVITATION_INVALID");
    // Shop leaves the network: its live tokens stop working, same error.
    const live = await issueConnectInvitation(db, B.ctx, { mode: "poster" });
    await setMembership(db, B.ctx, "revoked");
    expect(await code(previewInvitation(db, p2, live.payload))).toBe("NETWORK_INVITATION_INVALID");
  });

  it("enumeration: guessing is rate-limited per person and recorded as a signal; errors never reveal what exists", async () => {
    const B = await networkShop("Probe");
    const p = await actorFor(db, nextPhone());
    const results: string[] = [];
    for (let i = 0; i < 22; i++) results.push(await code(previewInvitation(db, p, `kredi:n:${"a".repeat(22)}${String(i).padStart(10, "0")}`)));
    expect(new Set(results.slice(0, 20))).toEqual(new Set(["NETWORK_INVITATION_INVALID"]));
    expect(results.slice(20)).toEqual(["RATE_LIMITED", "RATE_LIMITED"]);
    await runAnomalyDetection(db);
    const sig = (await db.execute(sql`select rule from intelligence_anomalies where rule = 'network_connect_probing'`)) as unknown as { rows: { rule: string }[] };
    expect(sig.rows.length).toBe(1);
    expect(B.ctx.shop.id).toBeTruthy();
  });

  it("revocation stops that shop's messages at send time, keeps the account and ledger intact, and is visible to the customer", async () => {
    const B = await networkShop("Revoke");
    const phone = nextPhone();
    const person = await actorFor(db, phone);
    const inv = await issueConnectInvitation(db, B.ctx, { mode: "single" });
    const { accountId } = await acceptInvitation(db, person, inv.payload, { displayName: "Karim" });
    await postCredit(db, B.ctx, accountId!, credit(5_000));
    const before = await moneyFingerprint(db);
    await revokeShopSharing(db, person, B.ctx.shop.id);
    expect(await moneyFingerprint(db)).toEqual(before);
    expect((await db.select().from(customerAccounts).where(eq(customerAccounts.id, accountId!)))[0]!.balanceMinor).toBe(5_000);
    const [conn] = await db.select().from(networkConnections).where(eq(networkConnections.shopId, B.ctx.shop.id));
    expect(conn).toMatchObject({ status: "revoked", revokedBy: "customer" });
    // A reminder queued afterwards is skipped with a reason; nothing is sent.
    await enqueueNotification(db, { shopId: B.ctx.shop.id, recipientPhone: phone, template: "reminder", payload: { shopName: "Revoke" } });
    await processNotifications(db);
    const [n] = await db.select().from(notifications).where(eq(notifications.recipientPhone, phone));
    expect(n).toMatchObject({ status: "skipped", lastError: "consent_revoked" });
    // Consent history is append-only and cannot be deleted.
    expect((await db.select().from(networkConsentEvents)).map((e) => e.event).sort()).toEqual(["granted", "revoked"]);
    expect(await dbError(db.delete(networkConsents))).toMatch(/KREDI_IMMUTABLE/);
    expect(await dbError(db.delete(networkConsentEvents))).toMatch(/KREDI_IMMUTABLE/);
    const mine = await myNetwork(db, person);
    expect(mine.shops[0]).toMatchObject({ shopId: B.ctx.shop.id, sharing: "revoked", how: "network" });
    // A customer added by a merchant (no grant) can also withdraw, recorded as a revocation.
    const C = await networkShop("Added by merchant");
    await customerIn(db, C.ctx, { name: "Added", phone });
    await revokeShopSharing(db, person, C.ctx.shop.id);
    const [rc] = await db.select().from(networkConsents).where(eq(networkConsents.recipientId, C.ctx.shop.id));
    expect(rc).toMatchObject({ status: "revoked", source: "revocation_without_grant" });
  });

  it("network failure isolation: with the network off, credit, payment and the customer portal are unaffected", async () => {
    const s = await merchantWithShop(db, "Isolated", null);
    await flag(db, "network_connections", false);
    expect(await code(issueConnectInvitation(db, s.ctx, { mode: "single" }))).toBe("FORBIDDEN");
    const a = await customerIn(db, s.ctx, { name: "Plain" });
    await postCredit(db, s.ctx, a.id, credit(1_000));
    await recordPayment(db, s.ctx, a.id, { amountMinor: 500, method: "cash", operationId: op(), notify: false });
    expect((await db.select().from(customerAccounts).where(eq(customerAccounts.id, a.id)))[0]!.balanceMinor).toBe(500);
  });

  it("staff cannot change membership or profile; only the owner can", async () => {
    const A = await networkShop("Roles");
    const staff = await staffOf(db, A.ctx, "staff");
    expect(await code(setMembership(db, staff, "revoked"))).toBe("FORBIDDEN");
    expect(await code(upsertProfile(db, staff, { slug: "roles-shop", displayName: "Roles", category: "grocery", city: "Rabat", services: [], languages: ["fr"], isPublic: true, indexable: false }))).toBe("FORBIDDEN");
  });
});

// ---------------------------------------------------------------- directory

describe("directory privacy (§17–§19, §38, §53–§55)", () => {
  it("returns only opted-in public fields; private, sandbox and non-member shops are indistinguishable from missing", async () => {
    await flag(db, "network_directory", true);
    const pub = await networkShop("Epicerie Atlas");
    await upsertProfile(db, pub.ctx, { slug: "epicerie-atlas", displayName: "Epicerie Atlas", category: "grocery", city: "Rabat", area: "Agdal", services: ["credit_book"], languages: ["fr", "ar"], isPublic: true, indexable: true });
    const priv = await networkShop("Epicerie Privee");
    await upsertProfile(db, priv.ctx, { slug: "epicerie-privee", displayName: "Epicerie Privee", category: "grocery", city: "Rabat", services: [], languages: ["fr"], isPublic: false, indexable: false });
    const a = await customerIn(db, pub.ctx, { name: "Secret Customer" });
    await postCredit(db, pub.ctx, a.id, credit(49_000));
    const r = await searchDirectory(db, "1.2.3.4", { text: "Epicerie" });
    expect(r.items.map((x) => x.slug)).toEqual(["epicerie-atlas"]);
    expect(Object.keys(r.items[0]!).sort()).toEqual(["area", "category", "city", "languages", "name", "openingHours", "services", "slug"]);
    expect(JSON.stringify(r)).not.toMatch(/49000|Secret|balance|customers|shopId|merchantId/i);
    expect(await publicProfile(db, "epicerie-privee")).toBeNull();
    expect(await publicProfile(db, "does-not-exist")).toBeNull();
    // Leaving the network takes the profile down at once.
    await setMembership(db, pub.ctx, "revoked");
    expect(await publicProfile(db, "epicerie-atlas")).toBeNull();
  });

  it("is rate-limited per caller, needs a query, has no 'list all', and is off unless enabled", async () => {
    expect(await code(searchDirectory(db, "9.9.9.9", { text: "ab" }))).toBe("FORBIDDEN");
    await flag(db, "network_directory", true);
    expect(await code(searchDirectory(db, "9.9.9.9", {}))).toBe("VALIDATION");
    expect(await code(searchDirectory(db, "9.9.9.9", { text: "a" }))).toBe("VALIDATION");
    // The two refused queries above count too (30 per caller per minute, whatever the query).
    const out: string[] = [];
    for (let i = 0; i < 30; i++) out.push(await code(searchDirectory(db, "9.9.9.9", { text: "zz" })));
    expect(out.filter((x) => x === "ok").length).toBe(28);
    expect(out.slice(28)).toEqual(["RATE_LIMITED", "RATE_LIMITED"]);
    const res = await call(directoryGet, { method: "GET", path: "/api/network/directory?offset=100000&q=zz" });
    expect([200, 429]).toContain(res.status);
  });

  it("no API route exposes an unrestricted network listing (§53)", () => {
    const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : [join(dir, f)]));
    const routes = files("src/app/api").filter((f) => f.endsWith("route.ts")).map((f) => f.replace(/\\/g, "/"));
    expect(routes.filter((r) => /network\/(all|graph|customers|everyone)/.test(r))).toEqual([]);
    expect(routes.filter((r) => r.includes("/network/")).every((r) => /\/(m|me|admin)\/network\/|\/api\/network\/directory\//.test(r))).toBe(true);
  });
});

// ---------------------------------------------------------------- partners

async function approvedPartner(scopes: string[] = ["shop:read", "customer:read", "transaction:read", "webhook:receive"]) {
  await flag(db, "partner_platform", true);
  const applicant = await actorFor(db, nextPhone());
  const app = await applyPartner(db, applicant, { name: "POS Plus", organizationName: "POS Plus SARL", businessPurpose: "Point of sale that shows the shop's credit book totals", technicalContact: "tech@posplus.ma", securityContact: "sec@posplus.ma", incidentContact: "ir@posplus.ma", dataRequirements: "Customer display names and transactions", retentionDays: 30, requestedScopes: scopes });
  const admin = await adminSession(db, "platform_owner", { stepUp: true });
  await reviewPartner(db, admin.actor, app.id, { to: "review", reason: "documents received" });
  await reviewPartner(db, admin.actor, app.id, { to: "approved", reason: "purpose fits", approvedScopes: scopes });
  const sb = await reviewPartner(db, admin.actor, app.id, { to: "sandbox", reason: "start testing" });
  return { app, admin, applicant, secret: sb.clientSecret!, clientId: sb.clientId, sandbox: sb.sandbox! };
}
const bearer = (t: string) => ({ authorization: `Bearer ${t}` });

describe("partner platform (§20–§23, §40–§44, §70–§71)", () => {
  it("cannot request write or unknown scopes; review is a state machine; the applicant cannot approve themselves", async () => {
    await flag(db, "partner_platform", true);
    const a = await actorFor(db, nextPhone());
    const base = { name: "X", organizationName: "X SARL", businessPurpose: "x".repeat(25), technicalContact: "t@x.ma", securityContact: "s@x.ma", incidentContact: "i@x.ma", dataRequirements: "x".repeat(12), retentionDays: 10 };
    expect(await code(applyPartner(db, a, { ...base, requestedScopes: ["ledger:write"] }))).toBe("VALIDATION");
    expect(await code(applyPartner(db, a, { ...base, requestedScopes: ["balance:write"] }))).toBe("VALIDATION");
    const app = await applyPartner(db, a, { ...base, requestedScopes: ["shop:read"] });
    const admin = await adminSession(db, "platform_owner", { stepUp: true });
    expect(await code(reviewPartner(db, admin.actor, app.id, { to: "active", reason: "skip ahead" }))).toBe("INVALID_STATE");
    const noStep = await adminSession(db, "platform_owner");
    expect(await code(reviewPartner(db, noStep.actor, app.id, { to: "review", reason: "x".repeat(6) }))).toBe("REAUTH_REQUIRED");
    const support = await adminSession(db, "support_admin", { stepUp: true });
    expect(await code(reviewPartner(db, support.actor, app.id, { to: "review", reason: "x".repeat(6) }))).toBe("FORBIDDEN");
  });

  it("sandbox: secret shown once; token for the synthetic shop only; never a production shop; phones and balances never returned", async () => {
    const p = await approvedPartner();
    const [sbShop] = await db.select().from(shops).where(eq(shops.id, p.sandbox.shopId));
    expect(sbShop!.isSandbox).toBe(true);
    const tok = await issuePartnerToken(db, { clientId: p.clientId, clientSecret: p.secret, installationId: p.sandbox.installationId });
    expect(tok.scope.split(" ").sort()).toEqual(["customer:read", "shop:read", "transaction:read", "webhook:receive"]);
    const res = await call(partnerCustomersGet, { method: "GET", headers: bearer(tok.access_token), path: "/api/partner/v1/customers" });
    expect(res.status).toBe(200);
    const items = (res.json.data as { items: Record<string, unknown>[] }).items;
    expect(items.length).toBe(5);
    expect(Object.keys(items[0]!).sort()).toEqual(["createdAt", "displayName", "id", "status"]);
    expect(JSON.stringify(res.json)).not.toMatch(/\+212|balance|limit|notes/i);
    expect((await db.select().from(networkAccessLog).where(eq(networkAccessLog.partnerAppId, p.app.id))).map((l) => [l.resource, l.resourceCount])).toEqual([["customer_accounts", 5]]);
    // Wrong secret / unknown client / someone else's installation: one generic answer.
    expect(await code(issuePartnerToken(db, { clientId: p.clientId, clientSecret: "kps_wrong", installationId: p.sandbox.installationId }))).toBe("UNAUTHENTICATED");
    expect(await code(issuePartnerToken(db, { clientId: "kp_nobody", clientSecret: p.secret, installationId: p.sandbox.installationId }))).toBe("UNAUTHENTICATED");
    // A sandbox partner cannot be installed on a real shop.
    const real = await merchantWithShop(db, "Real Shop", null);
    expect(await code(installPartner(db, real.ctx, { clientId: p.clientId, scopes: ["shop:read"] }))).toBe("NOT_FOUND");
  });

  it("scope escalation, cross-shop and IDOR attempts are refused; denials are audited and become a signal", async () => {
    const p = await approvedPartner(["shop:read", "customer:read"]);
    const tok = await issuePartnerToken(db, { clientId: p.clientId, clientSecret: p.secret, installationId: p.sandbox.installationId });
    const res = await call(partnerTxGet, { method: "GET", headers: bearer(tok.access_token), path: "/api/partner/v1/transactions" });
    expect([res.status, res.json.error?.details?.reason]).toEqual([403, "partner_scope"]);
    // Partner token used as a merchant API key or session: not accepted.
    const asKey = await call(merchantExportGet, { method: "GET", headers: bearer(tok.access_token) });
    expect([401, 403]).toContain(asKey.status);
    // Token from installation X cannot read shop Y: the shop is fixed by the token, not the request.
    const other = await approvedPartner(["shop:read", "customer:read"]);
    const r2 = await call(partnerCustomersGet, { method: "GET", headers: bearer(tok.access_token), path: `/api/partner/v1/customers?shopId=${other.sandbox.shopId}` });
    const ids = ((r2.json.data as { items: { id: string }[] }).items ?? []).map((x) => x.id);
    const otherAccounts = (await db.select({ id: customerAccounts.id }).from(customerAccounts).where(eq(customerAccounts.shopId, other.sandbox.shopId))).map((x) => x.id);
    expect(ids.some((i) => otherAccounts.includes(i))).toBe(false);
    for (let i = 0; i < 10; i++) await call(partnerTxGet, { method: "GET", headers: bearer(tok.access_token), path: "/api/partner/v1/transactions" });
    await runAnomalyDetection(db);
    expect(((await db.execute(sql`select count(*)::int n from intelligence_anomalies where rule = 'partner_scope_denials'`)) as unknown as { rows: { n: number }[] }).rows[0]!.n).toBe(1);
  });

  it("revocation is immediate: uninstall, suspension and secret rotation kill live tokens", async () => {
    const p = await approvedPartner();
    const owner = (await loadMerchantContext(db, { userId: (await db.execute(sql`select user_id from staff_members where shop_id = ${p.sandbox.shopId} limit 1`) as unknown as { rows: { user_id: string }[] }).rows[0]!.user_id, phone: "", name: null, locale: "fr", adminRole: null, sessionId: op(), requestId: op() }))!;
    const t1 = await issuePartnerToken(db, { clientId: p.clientId, clientSecret: p.secret, installationId: p.sandbox.installationId });
    const ok = await call(partnerCustomersGet, { method: "GET", headers: bearer(t1.access_token) });
    expect(ok.status).toBe(200);
    const rot = await rotatePartnerSecret(db, p.admin.actor, p.app.id);
    expect((await call(partnerCustomersGet, { method: "GET", headers: bearer(t1.access_token) })).status).toBe(401);
    expect(await code(issuePartnerToken(db, { clientId: p.clientId, clientSecret: p.secret, installationId: p.sandbox.installationId }))).toBe("UNAUTHENTICATED");
    const t2 = await issuePartnerToken(db, { clientId: p.clientId, clientSecret: rot.clientSecret, installationId: p.sandbox.installationId });
    await reviewPartner(db, p.admin.actor, p.app.id, { to: "suspended", reason: "credential leak reported" });
    expect((await call(partnerCustomersGet, { method: "GET", headers: bearer(t2.access_token) })).status).toBe(401);
    await reviewPartner(db, p.admin.actor, p.app.id, { to: "sandbox", reason: "contained, resume testing" });
    const t3 = await issuePartnerToken(db, { clientId: p.clientId, clientSecret: rot.clientSecret, installationId: p.sandbox.installationId });
    await uninstallPartner(db, owner, p.sandbox.installationId);
    expect((await call(partnerCustomersGet, { method: "GET", headers: bearer(t3.access_token) })).status).toBe(401);
    expect((await db.select().from(partnerAccessTokens)).every((t) => t.revokedAt !== null)).toBe(true);
  });

  it("partner webhooks: ids only, signed by the existing engine, and only while the installation holds webhook:receive", async () => {
    const p = await approvedPartner();
    const tok = await issuePartnerToken(db, { clientId: p.clientId, clientSecret: p.secret, installationId: p.sandbox.installationId });
    const res = await call(partnerWebhookPost, { headers: bearer(tok.access_token), body: { url: "https://hooks.posplus.ma/kredi", events: ["CreditPosted"] } });
    expect(res.status).toBe(200);
    const [hook] = await db.select().from(webhooks).where(eq(webhooks.partnerAppId, p.app.id));
    const [e] = await db.select().from(domainEvents).where(and(eq(domainEvents.shopId, p.sandbox.shopId), eq(domainEvents.type, "CreditPosted"))).limit(1);
    await enqueueWebhooksForEvent(db, e!);
    const [d] = await db.select().from(webhookDeliveries).where(eq(webhookDeliveries.webhookId, hook!.id));
    expect(Object.keys(d!.requestPayload as object).sort()).toEqual(["createdAt", "id", "objectId", "shopId", "type", "version"]);
    expect(JSON.stringify(d!.requestPayload)).not.toMatch(/amount|balance|reference/i);
    // Scope removed from the installation: no more deliveries.
    await db.execute(sql`update merchant_partner_installations set scopes = '["shop:read"]'::jsonb where id = ${p.sandbox.installationId}`);
    const [e2] = await db.select().from(domainEvents).where(and(eq(domainEvents.shopId, p.sandbox.shopId), eq(domainEvents.type, "CreditPosted"))).offset(1).limit(1);
    expect(await enqueueWebhooksForEvent(db, e2!)).toBe(0);
  });

  it("the partner token endpoint works without a browser Origin, and a cookie session cannot use partner routes", async () => {
    const p = await approvedPartner();
    const res = await call(partnerTokenPost, { body: { client_id: p.clientId, client_secret: p.secret, installation_id: p.sandbox.installationId }, origin: null });
    expect(res.status).toBe(200);
    const merchant = await merchantWithShop(db, "Cookie", null);
    const cookie = await sessionCookieFor(db, merchant.ctx.userId);
    expect((await call(partnerCustomersGet, { method: "GET", cookie })).status).toBe(401);
  });
});

// ---------------------------------------------------------------- portability

describe("data portability (§32–§34)", () => {
  it("customer export contains only their own accounts; merchant export only the own shop; both audited and rate-limited", async () => {
    const A = await networkShop("Export A");
    const B = await networkShop("Export B");
    const phone = nextPhone();
    const a = await customerIn(db, A.ctx, { name: "Me at A", phone });
    await postCredit(db, A.ctx, a.id, credit(7_000));
    const stranger = await customerIn(db, B.ctx, { name: "Stranger at B", phone: nextPhone() });
    await postCredit(db, B.ctx, stranger.id, credit(9_000));
    const me = await actorFor(db, phone);
    const mine = await customerExport(db, me);
    expect(mine.accounts.map((x) => x.displayName)).toEqual(["Me at A"]);
    expect(JSON.stringify(mine)).not.toMatch(/Stranger|9000/);
    const shopA = await merchantExport(db, A.ctx);
    expect(shopA.customers.map((c) => c.name)).toEqual(["Me at A"]);
    expect(JSON.stringify(shopA)).not.toMatch(/Stranger|Export B/);
    const staff = await staffOf(db, A.ctx, "manager");
    expect(await code(merchantExport(db, staff))).toBe("FORBIDDEN");
    expect(await code(merchantExport(db, A.ctx))).toBe("ok");
    expect(await code(merchantExport(db, A.ctx))).toBe("ok");
    expect(await code(merchantExport(db, A.ctx))).toBe("RATE_LIMITED");
    expect((await db.select().from(auditLogs).where(eq(auditLogs.action, "network.export_merchant"))).length).toBe(3);
    const res = await call(meNetworkGet, { method: "GET", cookie: await sessionCookieFor(db, me.userId) });
    expect(res.status).toBe(200);
  });
});

// ---------------------------------------------------------------- referrals, analytics, financial isolation

describe("referrals, analytics and financial isolation (§27–§28, §51, §82)", () => {
  it("referrals sharing a device become a review signal (never an automatic rejection)", async () => {
    const m = await Promise.all([1, 2, 3, 4].map((i) => merchantWithShop(db, `Ref ${i}`, null)));
    for (const x of m.slice(1)) await db.insert(merchantReferrals).values({ referrerMerchantId: m[0]!.ctx.shop.merchantId, referralCode: "ABC", referredMerchantId: x.ctx.shop.merchantId, status: "signed_up", deviceFingerprint: "dev-1" });
    await runAnomalyDetection(db);
    const rows = ((await db.execute(sql`select rule, evidence from intelligence_anomalies where rule = 'referral_farming'`)) as unknown as { rows: { evidence: { referrals: number } }[] }).rows;
    expect(rows[0]!.evidence.referrals).toBe(3);
    expect((await db.select().from(merchantReferrals)).every((r) => r.status === "signed_up")).toBe(true);
  });

  it("network analytics are counts with small-cell suppression; no relationship or money appears", async () => {
    const B = await networkShop("Metrics");
    const p = await actorFor(db, nextPhone());
    await acceptInvitation(db, p, (await issueConnectInvitation(db, B.ctx, { mode: "single" })).payload, { displayName: "Only One" });
    const admin = await adminSession(db, "security_admin");
    const m = await networkMetrics(db, admin.actor);
    expect(m.customers.connections30d).toBe("<5");
    expect(JSON.stringify(m)).not.toMatch(/Only One|Minor|balance|shopId/);
    const support = await adminSession(db, "support_admin");
    expect(await code(networkMetrics(db, support.actor))).toBe("FORBIDDEN");
  });

  it("network code never writes financial tables and imports no ledger writer except the sandbox seeder", () => {
    const files = readdirSync("src/server/network").map((f) => join("src/server/network", f));
    for (const f of files) {
      const s = readFileSync(f, "utf8");
      expect(s, f).not.toMatch(/\.(insert|update|delete)\(\s*(ledgerTransactions|payments|paymentRefunds|settlementBatches|settlementItems|journalEntries|journalLines|merchantSubscriptions)\b/);
      expect(s, f).not.toMatch(/update\s+(ledger_transactions|customer_accounts|payments)\b/i);
      if (!f.endsWith("partners.ts")) expect(s, f).not.toMatch(/\b(postCredit|recordPayment|reverseTransaction|refundPayment)\b/);
    }
    // partners.ts posts only into synthetic sandbox shops, through the normal ledger services.
    expect(readFileSync("src/server/network/partners.ts", "utf8")).toMatch(/isSandbox: true/);
  });

  it("API accept route requires a session and validates input", async () => {
    expect((await call(acceptPost, { body: { token: "x".repeat(20), displayName: "A" } })).status).toBe(401);
  });
});

describe("AI, offline and admin boundaries (§37, §49–§50, §64, §82)", () => {
  it("AI has no network tool, and offline sync carries no network or permission operation", () => {
    const catalog = readFileSync("src/server/intelligence/ai/catalog.ts", "utf8");
    expect(catalog).not.toMatch(/network|partner|consent|connection/i);
    const validation = readFileSync("src/lib/validation.ts", "utf8");
    const kinds = [...validation.matchAll(/kind: z\.literal\("(\w+)"\)/g)].map((m) => m[1]);
    // Phase 20 added the POS `sale` operation; still no network, consent or permission operation.
    expect(kinds.sort()).toEqual(["cashSale", "createCustomer", "credit", "payment", "reversal", "sale"]);
  });

  it("an admin can suspend a shop's membership (network.manage + reason); the merchant cannot lift it", async () => {
    await flag(db, "network_directory", true);
    const A = await networkShop("Suspend Me");
    await upsertProfile(db, A.ctx, { slug: "suspend-me", displayName: "Suspend Me", category: "cafe", city: "Fes", services: [], languages: ["ar"], isPublic: true, indexable: false });
    expect(await publicProfile(db, "suspend-me")).not.toBeNull();
    const sec = await adminSession(db, "security_admin", { stepUp: true });
    const { adminSetMembership } = await import("@/server/network/directory");
    await adminSetMembership(db, sec.actor, A.ctx.shop.id, "suspended", "invitation spam confirmed");
    expect(await publicProfile(db, "suspend-me")).toBeNull();
    expect((await setMembership(db, A.ctx, "active")).status).toBe("suspended");
    expect(await code(issueConnectInvitation(db, A.ctx, { mode: "single" }))).toBe("FORBIDDEN");
    const support = await adminSession(db, "support_admin", { stepUp: true });
    expect(await code(adminSetMembership(db, support.actor, A.ctx.shop.id, "active", "please restore"))).toBe("FORBIDDEN");
  });
});
