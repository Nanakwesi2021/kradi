import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import { apiKeys, domainEvents, ledgerTransactions, staffMembers, webhookDeliveries, webhooks } from "@/server/db/schema";
import { createApiKey, revokeApiKey } from "@/server/auth/api_keys";
import { createWebhook, merchantRetryDelivery, setWebhookStatus } from "@/server/webhooks/manage";
import { backoffMs, claimDue, isPrivateAddress, MAX_ATTEMPTS, processWebhookDeliveries, publicPayload, validateWebhookUrl, type Sender } from "@/server/webhooks/engine";
import { dispatchDomainEvents } from "@/server/domain/notifications";
import { postCredit } from "@/server/domain/ledger";
import { POST as v1Payment } from "@/app/api/v1/accounts/[id]/payments/route";
import { GET as v1Customers } from "@/app/api/v1/customers/route";
import { POST as appCredit } from "@/app/api/accounts/[id]/credit/route";
import { GET as meAccounts } from "@/app/api/me/accounts/route";
import { customerIn, freshDb, merchantWithShop, op } from "../helpers";

/**
 * Phase 14 platform, re-audited in Phase 16 (§25, §28–§30, §61): API keys
 * are tenant-scoped and scope-checked, webhooks are SSRF-guarded, signed with
 * the endpoint's own secret, de-duplicated, retried with backoff, dead-
 * lettered, replayable, fair across tenants, and never touch the ledger.
 */
let db: Db;
beforeEach(async () => {
  db = await freshDb();
  process.env.KREDI_WEBHOOK_ALLOW_PRIVATE = "0";
});

const credit = (amountMinor: number) => ({ amountMinor, operationId: op(), overrideLimit: false, notify: false });
const pay = (amountMinor: number) => ({ amountMinor, method: "cash" as const, operationId: op(), notify: false });
const publicDns = async () => ["93.184.216.34"];

async function keyCall(
  handler: (req: Request, ctx?: { params?: Promise<Record<string, string>> }) => Promise<Response>,
  opts: { method?: string; key?: string; body?: unknown; params?: Record<string, string>; cookie?: string; origin?: string; path?: string },
) {
  const headers = new Headers({ host: "kredi.test", "content-type": "application/json" });
  if (opts.key) headers.set("authorization", `Bearer ${opts.key}`);
  if (opts.cookie) headers.set("cookie", opts.cookie);
  if (opts.origin) headers.set("origin", opts.origin);
  const req = new Request(`https://kredi.test${opts.path ?? "/api/v1/x"}`, { method: opts.method ?? "POST", headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
  const res = await handler(req, { params: Promise.resolve(opts.params ?? {}) });
  return { status: res.status, json: (await res.json()) as { data?: unknown; error?: { code: string; details?: Record<string, unknown> }; status?: string }, headers: res.headers };
}

describe("API keys: tenant scope, scopes, CSRF, revocation (§25, §61)", () => {
  it("a key acts in its own shop only, only on /api/v1 routes, only with its scopes", async () => {
    const a = await merchantWithShop(db, "Shop A", null);
    const b = await merchantWithShop(db, "Shop B", null);
    const ca = await customerIn(db, a.ctx);
    const cb = await customerIn(db, b.ctx);
    await postCredit(db, a.ctx, ca.id, credit(5_000));
    await postCredit(db, b.ctx, cb.id, credit(5_000));
    const { key } = await createApiKey(db, a.ctx, { name: "Till", scopes: ["payments:write", "customers:read"] });

    // External caller (no Origin, no cookie): accepted on v1 thanks to the key.
    const ok = await keyCall(v1Payment, { key, body: pay(1_000), params: { id: ca.id } });
    expect(ok.status).toBe(200);
    expect(ok.json.status).toBe("posted");
    // Another tenant's account: not found, nothing posted there.
    const cross = await keyCall(v1Payment, { key, body: pay(1_000), params: { id: cb.id } });
    expect(cross.status).toBe(404);
    // Same key on a session route (not v1): the key is ignored → unauthenticated (and CSRF-blocked).
    const app = await keyCall(appCredit, { key, body: credit(100), params: { id: ca.id } });
    expect(app.status).toBe(403);
    const portal = await keyCall(meAccounts, { method: "GET", key });
    expect(portal.status).toBe(401);
    // Customers list: own shop only.
    const list = await keyCall(v1Customers, { method: "GET", key });
    expect(JSON.stringify(list.json)).toContain(ca.id);
    expect(JSON.stringify(list.json)).not.toContain(cb.id);
    const bLedger = await db.select().from(ledgerTransactions).where(eq(ledgerTransactions.accountId, cb.id));
    expect(bLedger).toHaveLength(1);
  });

  it("missing scope → FORBIDDEN; bad, revoked, expired key, or creator no longer owner → UNAUTHENTICATED", async () => {
    const a = await merchantWithShop(db, "Shop A", null);
    const ca = await customerIn(db, a.ctx);
    await postCredit(db, a.ctx, ca.id, credit(5_000));
    const readOnly = await createApiKey(db, a.ctx, { name: "Read", scopes: ["customers:read"] });
    expect((await keyCall(v1Payment, { key: readOnly.key, body: pay(100), params: { id: ca.id } })).json.error?.code).toBe("FORBIDDEN");
    expect((await keyCall(v1Payment, { key: "kr_live_" + "x".repeat(43), body: pay(100), params: { id: ca.id } })).status).toBe(401);

    const k = await createApiKey(db, a.ctx, { name: "W", scopes: ["payments:write"] });
    await revokeApiKey(db, a.ctx, k.id);
    expect((await keyCall(v1Payment, { key: k.key, body: pay(100), params: { id: ca.id } })).status).toBe(401);

    const e = await createApiKey(db, a.ctx, { name: "E", scopes: ["payments:write"] });
    await db.update(apiKeys).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(apiKeys.id, e.id));
    expect((await keyCall(v1Payment, { key: e.key, body: pay(100), params: { id: ca.id } })).status).toBe(401);

    const o = await createApiKey(db, a.ctx, { name: "O", scopes: ["payments:write"] });
    await db.update(staffMembers).set({ status: "suspended" }).where(and(eq(staffMembers.shopId, a.ctx.shop.id), eq(staffMembers.userId, a.ctx.userId)));
    expect((await keyCall(v1Payment, { key: o.key, body: pay(100), params: { id: ca.id } })).status).toBe(401);
    // Nothing was posted by any refused call.
    expect(await db.select().from(ledgerTransactions).where(eq(ledgerTransactions.accountId, ca.id))).toHaveLength(1);
  });

  it("a key never carries more than the manager role (no refunds, no staff, no settings)", async () => {
    const a = await merchantWithShop(db, "Shop A", null);
    const { key } = await createApiKey(db, a.ctx, { name: "Till", scopes: ["customers:read"] });
    const [row] = await db.select().from(apiKeys).where(eq(apiKeys.shopId, a.ctx.shop.id));
    expect(row!.keyHash).not.toContain(key.slice(8, 20)); // only the hash is stored
    const { contextFromApiKey } = await import("@/server/auth/api_keys");
    const ctx = await contextFromApiKey(db, key, "r");
    expect(ctx!.merchant.role).toBe("manager");
    expect(ctx!.actor.adminRole).toBeNull();
  });

  it("idempotency through the API under concurrent duplicates: one financial effect", async () => {
    const a = await merchantWithShop(db, "Shop A", null);
    const ca = await customerIn(db, a.ctx);
    await postCredit(db, a.ctx, ca.id, credit(50_000));
    const { key } = await createApiKey(db, a.ctx, { name: "Till", scopes: ["payments:write"] });
    const body = pay(1_000);
    const results = await Promise.all(Array.from({ length: 20 }, () => keyCall(v1Payment, { key, body, params: { id: ca.id } })));
    const ok = results.filter((r) => r.status === 200);
    expect(ok.length).toBe(20);
    expect(new Set(ok.map((r) => (r.json.data as { transaction: { id: string } }).transaction.id)).size).toBe(1);
    expect(ok.filter((r) => r.json.status === "posted")).toHaveLength(1);
    const rows = await db.select().from(ledgerTransactions).where(and(eq(ledgerTransactions.accountId, ca.id), eq(ledgerTransactions.type, "payment")));
    expect(rows).toHaveLength(1);
  });

  it("per-key rate limit is shared state in the database: 429 with Retry-After, other tenants unaffected", async () => {
    const a = await merchantWithShop(db, "Shop A", null);
    const b = await merchantWithShop(db, "Shop B", null);
    const ka = await createApiKey(db, a.ctx, { name: "A", scopes: ["customers:read"] });
    const kb = await createApiKey(db, b.ctx, { name: "B", scopes: ["customers:read"] });
    // Pre-fill A's current window to the limit (as other instances would have).
    await db.execute(sql`insert into rate_limit_counters (bucket, window_start, count) values (${`k:${ka.id}`}, to_timestamp(floor(extract(epoch from now()) / 60) * 60), 120)`);
    const limited = await keyCall(v1Customers, { method: "GET", key: ka.key });
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await keyCall(v1Customers, { method: "GET", key: kb.key })).status).toBe(200);
  });
});

describe("webhooks: SSRF, signing, retries, dead letter, replay, fairness (§28–§30, §61)", () => {
  it("refuses non-HTTPS, credentials, odd ports and private or internal destinations", () => {
    for (const u of ["http://example.com/h", "https://user:pw@example.com/h", "https://example.com:22/h", "https://localhost/h", "https://10.0.0.5/h", "https://169.254.169.254/latest", "https://[::1]/h", "https://db.internal/h"]) {
      expect(validateWebhookUrl(u).ok, u).toBe(false);
    }
    expect(validateWebhookUrl("https://hooks.example.com/kredi").ok).toBe(true);
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "::1", "fd00::1", "::ffff:10.0.0.1"]) expect(isPrivateAddress(ip), ip).toBe(true);
    expect(isPrivateAddress("93.184.216.34")).toBe(false);
  });

  it("delivers once per (webhook, event), signed with the endpoint's own secret, public fields only; other shops' events never leave", async () => {
    const a = await merchantWithShop(db, "Shop A", null);
    const b = await merchantWithShop(db, "Shop B", null);
    const { secret } = await createWebhook(db, a.ctx, { url: "https://hooks.example.com/a", events: ["*"] });
    const ca = await customerIn(db, a.ctx);
    const cb = await customerIn(db, b.ctx);
    await postCredit(db, a.ctx, ca.id, credit(2_500));
    await postCredit(db, b.ctx, cb.id, credit(2_500));
    await dispatchDomainEvents(db);
    await dispatchDomainEvents(db); // re-dispatch is a no-op
    const sent: { url: string; headers: Record<string, string>; body: string }[] = [];
    const send: Sender = async (url, init) => (sent.push({ url, headers: init.headers, body: init.body }), { status: 200 });
    const r = await processWebhookDeliveries(db, { send, resolve: publicDns });
    expect(r.delivered).toBe(r.claimed);
    const types = sent.map((s) => JSON.parse(s.body).type).sort();
    expect(types).toEqual(["CreditPosted", "CustomerCreated"]);
    for (const s of sent) {
      const body = JSON.parse(s.body);
      expect(body.shopId).toBe(a.ctx.shop.id);
      expect(body.data).not.toHaveProperty("notifyRequested");
      expect(body.data).not.toHaveProperty("locale");
      const [t, v1] = s.headers["X-Kredi-Signature"]!.split(",").map((p) => p.split("=")[1]!);
      expect(v1).toBe(createHmac("sha256", secret).update(`${t}.${s.body}`).digest("hex"));
      expect(s.headers["X-Kredi-Event-Id"]).toBe(body.id);
    }
    // Second run: nothing left to send (no duplicate delivery).
    expect((await processWebhookDeliveries(db, { send, resolve: publicDns })).claimed).toBe(0);
    const [stored] = await db.select().from(webhooks).where(eq(webhooks.shopId, a.ctx.shop.id));
    expect(stored!.secretCiphertext).not.toContain(secret.slice(6, 20));
  });

  it("failing endpoint: bounded retries with growing jittered backoff, then DEAD (kept, reviewable); the ledger is untouched", async () => {
    const a = await merchantWithShop(db, "Shop A", null);
    await createWebhook(db, a.ctx, { url: "https://hooks.example.com/down", events: ["CreditPosted"] });
    const ca = await customerIn(db, a.ctx);
    await postCredit(db, a.ctx, ca.id, credit(2_500));
    await dispatchDomainEvents(db);
    const down: Sender = async () => ({ status: 503 });
    for (let i = 0; i < MAX_ATTEMPTS + 3; i++) {
      await processWebhookDeliveries(db, { send: down, resolve: publicDns });
      await db.update(webhookDeliveries).set({ nextAttemptAt: new Date(Date.now() - 1000) }).where(eq(webhookDeliveries.status, "pending"));
    }
    const [d] = await db.select().from(webhookDeliveries);
    expect([d!.status, d!.attempts, d!.lastError]).toEqual(["dead", MAX_ATTEMPTS, "http_503"]);
    expect(backoffMs(1, () => 0.5)).toBe(30_000);
    expect(backoffMs(4, () => 0.5)).toBe(240_000);
    expect(backoffMs(30, () => 0.5)).toBe(6 * 3_600_000);
    const [hook] = await db.select().from(webhooks);
    expect(hook!.status).toBe("active"); // 8 failures < failing threshold (10)
    // Manual retry by the owner puts it back once; success clears it.
    await merchantRetryDelivery(db, a.ctx, d!.id, "retry");
    const okSend: Sender = async () => ({ status: 204 });
    expect((await processWebhookDeliveries(db, { send: okSend, resolve: publicDns })).delivered).toBe(1);
    expect(await db.select().from(ledgerTransactions)).toHaveLength(1);
  });

  it("worker crash mid-delivery: the lease expires and the delivery is sent again (at-least-once); concurrent workers never claim the same row", async () => {
    const a = await merchantWithShop(db, "Shop A", null);
    await createWebhook(db, a.ctx, { url: "https://hooks.example.com/a", events: ["CreditPosted"] });
    const ca = await customerIn(db, a.ctx);
    for (let i = 0; i < 5; i++) await postCredit(db, a.ctx, ca.id, credit(1_000));
    await dispatchDomainEvents(db);
    const [c1, c2] = await Promise.all([claimDue(db, 3), claimDue(db, 3)]);
    const ids = [...c1, ...c2].map((d) => d.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBe(5);
    // Crash: nobody finishes. Nothing is due until the lease expires.
    expect((await claimDue(db, 10)).length).toBe(0);
    await db.update(webhookDeliveries).set({ nextAttemptAt: new Date(Date.now() - 1) });
    const again = await claimDue(db, 10);
    expect(again.map((d) => d.attempts)).toEqual([2, 2, 2, 2, 2]);
  });

  it("an endpoint that hangs is cut at the timeout; a disabled endpoint receives nothing", async () => {
    const a = await merchantWithShop(db, "Shop A", null);
    const { id } = await createWebhook(db, a.ctx, { url: "https://hooks.example.com/a", events: ["CreditPosted"] });
    const ca = await customerIn(db, a.ctx);
    await postCredit(db, a.ctx, ca.id, credit(1_000));
    await dispatchDomainEvents(db);
    await setWebhookStatus(db, a.ctx, id, "disabled");
    let called = 0;
    const r = await processWebhookDeliveries(db, { send: async () => (called++, { status: 200 }), resolve: publicDns });
    expect([r.claimed, called]).toEqual([0, 0]);
    const [d] = await db.select().from(webhookDeliveries);
    expect(d!.status).toBe("pending"); // kept, not lost
    await setWebhookStatus(db, a.ctx, id, "active");
    const hang: Sender = (_u, init) => new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "TimeoutError" }))));
    const t = Date.now();
    const out = await processWebhookDeliveries(db, { send: (u, i) => hang(u, { ...i, signal: AbortSignal.timeout(200) }), resolve: publicDns });
    expect(Date.now() - t).toBeLessThan(5_000);
    expect(out.failed).toBe(1);
    expect((await db.select().from(webhookDeliveries))[0]!.lastError).toBe("timeout");
  });

  it("DNS that resolves to a private address is refused at delivery time (rebinding guard)", async () => {
    const a = await merchantWithShop(db, "Shop A", null);
    await createWebhook(db, a.ctx, { url: "https://evil.example.com/h", events: ["CreditPosted"] });
    const ca = await customerIn(db, a.ctx);
    await postCredit(db, a.ctx, ca.id, credit(1_000));
    await dispatchDomainEvents(db);
    let called = 0;
    await processWebhookDeliveries(db, { send: async () => (called++, { status: 200 }), resolve: async () => ["10.0.0.7"] });
    expect(called).toBe(0);
    expect((await db.select().from(webhookDeliveries))[0]!.lastError).toMatch(/private_address/);
  });

  it("replay sends the same event id as a new delivery; it never re-emits the event or touches the ledger", async () => {
    const a = await merchantWithShop(db, "Shop A", null);
    await createWebhook(db, a.ctx, { url: "https://hooks.example.com/a", events: ["CreditPosted"] });
    const ca = await customerIn(db, a.ctx);
    await postCredit(db, a.ctx, ca.id, credit(1_000));
    await dispatchDomainEvents(db);
    const ok: Sender = async () => ({ status: 200 });
    await processWebhookDeliveries(db, { send: ok, resolve: publicDns });
    const [d] = await db.select().from(webhookDeliveries);
    const events = (await db.select().from(domainEvents)).length;
    const r = await merchantRetryDelivery(db, a.ctx, d!.id, "replay");
    expect(r.id).not.toBe(d!.id);
    await processWebhookDeliveries(db, { send: ok, resolve: publicDns });
    const all = await db.select().from(webhookDeliveries);
    expect(all).toHaveLength(2);
    expect(new Set(all.map((x) => x.eventId)).size).toBe(1);
    expect(all.every((x) => x.status === "delivered")).toBe(true);
    expect((await db.select().from(domainEvents)).length).toBe(events);
    expect(await db.select().from(ledgerTransactions)).toHaveLength(1);
    // Another shop's owner cannot replay it.
    const b = await merchantWithShop(db, "Shop B", null);
    await expect(merchantRetryDelivery(db, b.ctx, d!.id, "replay")).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("noisy neighbour: one tenant's backlog cannot take a whole run; every endpoint gets a share", async () => {
    const a = await merchantWithShop(db, "Busy", null);
    const b = await merchantWithShop(db, "Quiet", null);
    await createWebhook(db, a.ctx, { url: "https://hooks.example.com/a", events: ["CreditPosted"] });
    await createWebhook(db, b.ctx, { url: "https://hooks.example.com/b", events: ["CreditPosted"] });
    const ca = await customerIn(db, a.ctx);
    const cb = await customerIn(db, b.ctx);
    for (let i = 0; i < 40; i++) await postCredit(db, a.ctx, ca.id, credit(100));
    await postCredit(db, b.ctx, cb.id, credit(100));
    await dispatchDomainEvents(db);
    const claimed = await claimDue(db, 20);
    const byShop = claimed.reduce<Record<string, number>>((m, d) => ((m[d.webhookId] = (m[d.webhookId] ?? 0) + 1), m), {});
    expect(Object.keys(byShop)).toHaveLength(2);
    expect(Math.max(...Object.values(byShop))).toBeLessThanOrEqual(10);
  });

  it("public payload is an allow-list (no internal flags or free text)", () => {
    const p = publicPayload({ id: "e", type: "DisputeOpened", shopId: "s", aggregateId: "a", createdAt: new Date(0), payload: { reason: "free text", notifyRequested: true, amountMinor: 5 } });
    expect(p.data).toEqual({ amountMinor: 5 });
    expect(p.version).toBe(1);
  });
});
