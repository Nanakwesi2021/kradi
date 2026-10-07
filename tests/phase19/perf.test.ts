import { mkdirSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { acceptInvitation, issueConnectInvitation } from "@/server/network/connections";
import { searchDirectory, setMembership } from "@/server/network/directory";
import { applyPartner, issuePartnerToken, partnerCustomers, partnerFromRequest, reviewPartner } from "@/server/network/partners";
import { postCredit } from "@/server/domain/ledger";
import { actorFor, adminSession, customerIn, freshDb, merchantWithShop, nextPhone, op } from "../helpers";
import { flag } from "../phase12/world";

/**
 * Network performance on PGlite (Phase 19 §78). MEASURED on one laptop,
 * in-process database; not a production capacity claim. → docs/perf/phase19-network.json
 */
const stats = (ms: number[]) => {
  const s = [...ms].sort((a, b) => a - b);
  const q = (p: number) => Math.round(s[Math.min(s.length - 1, Math.floor(p * s.length))]! * 10) / 10;
  return { n: s.length, p50: q(0.5), p95: q(0.95), max: q(1) };
};
const time = async <T,>(fn: () => Promise<T>, out: number[]) => {
  const t = performance.now();
  const r = await fn();
  out.push(performance.now() - t);
  return r;
};

const run = process.env.PERF === "1" ? describe : describe.skip;

run("network performance (PGlite, PERF=1)", () => {
  it("directory search over 1 000 profiles, 100 connections, partner reads, and ledger latency alongside", { timeout: 900_000 }, async () => {
    const db = await freshDb();
    await flag(db, "network_directory", true);
    await flag(db, "network_connections", true);
    await flag(db, "partner_platform", true);
    const owner = (await merchantWithShop(db, "Seed", null)).ctx;
    // 1 000 public profiles written directly (fixture), each with an active membership on its own shop.
    await db.execute(sql`
      with s as (insert into shops (merchant_id, name) select ${owner.shop.merchantId}, 'Shop ' || g from generate_series(1, 1000) g returning id, name)
      , m as (insert into network_memberships (shop_id, merchant_id, status, activated_at) select id, ${owner.shop.merchantId}, 'active', now() from s returning shop_id)
      insert into shop_public_profiles (shop_id, slug, display_name, category, city, area, is_public)
      select s.id, 'shop-' || replace(s.name, 'Shop ', ''), 'Epicerie ' || s.name, (array['grocery','bakery','cafe','pharmacy'])[1 + (abs(hashtext(s.name)) % 4)], (array['Rabat','Casablanca','Fes','Tanger'])[1 + (abs(hashtext(s.id::text)) % 4)], 'Centre', true from s`);
    const dir: number[] = [];
    for (let i = 0; i < 25; i++) await time(() => searchDirectory(db, `perf-${i}`, { text: "Epicerie", city: ["Rabat", "Fes"][i % 2] }), dir);

    const shop = await merchantWithShop(db, "Connect", null);
    await setMembership(db, shop.ctx, "active");
    // One counter poster (up to 200 uses) for 100 customers; single-use QRs are limited to 60 per shop per hour.
    const conn: number[] = [];
    const poster = await issueConnectInvitation(db, shop.ctx, { mode: "poster" });
    for (let i = 0; i < 100; i++) {
      const person = await actorFor(db, nextPhone());
      await time(() => acceptInvitation(db, person, poster.payload, { displayName: `Client ${i}` }), conn);
    }

    const applicant = await actorFor(db, nextPhone());
    const app = await applyPartner(db, applicant, { name: "Perf", organizationName: "Perf SARL", businessPurpose: "x".repeat(30), technicalContact: "t@p.ma", securityContact: "s@p.ma", incidentContact: "i@p.ma", dataRequirements: "x".repeat(12), retentionDays: 7, requestedScopes: ["customer:read"] });
    const admin = await adminSession(db, "platform_owner", { stepUp: true });
    await reviewPartner(db, admin.actor, app.id, { to: "review", reason: "perf test" });
    await reviewPartner(db, admin.actor, app.id, { to: "approved", reason: "perf test", approvedScopes: ["customer:read"] });
    const sb = await reviewPartner(db, admin.actor, app.id, { to: "sandbox", reason: "perf test" });
    const tok = await issuePartnerToken(db, { clientId: sb.clientId, clientSecret: sb.clientSecret!, installationId: sb.sandbox!.installationId });
    const partner: number[] = [];
    for (let i = 0; i < 50; i++) {
      await time(async () => {
        const req = new Request("https://kredi.test/x", { headers: { authorization: `Bearer ${tok.access_token}` } });
        return partnerCustomers(db, await partnerFromRequest(db, req, "customer:read", op()), {}, op());
      }, partner);
    }

    // Ledger latency with network work interleaved (PGlite is single-threaded: this shows no added cost per call, not contention).
    const a = await customerIn(db, shop.ctx, { name: "Ledger", phone: nextPhone() });
    const ledgerAlone: number[] = [];
    for (let i = 0; i < 30; i++) await time(() => postCredit(db, shop.ctx, a.id, { amountMinor: 100, operationId: op(), overrideLimit: false, notify: false }), ledgerAlone);
    const ledgerMixed: number[] = [];
    for (let i = 0; i < 30; i++) {
      await searchDirectory(db, `mix-${i}`, { text: "Epicerie" });
      await time(() => postCredit(db, shop.ctx, a.id, { amountMinor: 100, operationId: op(), overrideLimit: false, notify: false }), ledgerMixed);
    }
    const out = { measuredAt: new Date().toISOString(), environment: { database: "PGlite (PostgreSQL 16, in-process WASM)", node: process.version }, directorySearchMs: { profiles: 1000, ...stats(dir) }, connectionAcceptMs: stats(conn), partnerCustomersReadMs: stats(partner), ledgerCreditMs: { alone: stats(ledgerAlone), interleavedWithDirectorySearch: stats(ledgerMixed) } };
    mkdirSync("docs/perf", { recursive: true });
    writeFileSync("docs/perf/phase19-network.json", JSON.stringify(out, null, 2) + "\n");
    expect(conn.length).toBe(100);
  });
});
