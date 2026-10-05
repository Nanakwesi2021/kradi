/**
 * Core user journeys over real HTTP against a production build (Phase 16 §40–§42).
 *
 *   DATABASE_URL=postgres://…  (the disposable load database)  next start -p 3210
 *   DATABASE_URL=… BASE=http://localhost:3210 node scripts/http-journeys.mjs
 *
 * Creates (in the load database only) sessions for one merchant, one customer
 * and one platform admin, then measures each journey step: server time to
 * first byte and total time (sequential, warm), plus first-load JS/CSS of
 * every page (sum of the referenced /_next/static files, raw and gzip) from
 * .next/static. Writes docs/perf/phase16-http.json. Never run against
 * production data.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync, existsSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import pg from "pg";

const BASE = process.env.BASE ?? "http://localhost:3210";
const RUNS = Number(process.env.RUNS ?? 30);
const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();

const tokenHash = (t) => createHash("sha256").update(t).digest("base64url");
async function session(userId) {
  const token = randomBytes(32).toString("base64url");
  await db.query("insert into sessions (user_id, token_hash, expires_at, reauthenticated_at) values ($1, $2, now() + interval '2 hours', now())", [userId, tokenHash(token)]);
  return `kredi_session=${token}`;
}

// A shop owner of a single-shop merchant, one of their customers (as a portal user), and an admin.
const { rows: [m] } = await db.query(`select sm.user_id, s.id as shop_id, s.merchant_id from shops s join staff_members sm on sm.shop_id = s.id where s.name = 'Shop 0500'`);
const { rows: [acc] } = await db.query("select a.id, c.phone from customer_accounts a join customers c on c.id = a.customer_id where a.shop_id = $1 order by a.id limit 1", [m.shop_id]);
const { rows: [cu] } = await db.query("insert into users (phone, name) values ($1, 'Client') on conflict (phone) do update set name = excluded.name returning id", [acc.phone]);
const { rows: [adm] } = await db.query("insert into users (phone, name) values ('+212799999999', 'Admin load') on conflict (phone) do update set name = excluded.name returning id");
await db.query("insert into platform_admins (user_id, role, reason) values ($1, 'platform_owner', 'load test') on conflict do nothing", [adm.id]);
const merchant = await session(m.user_id);
const customer = await session(cu.id);
const admin = await session(adm.id);
const { rows: [tx] } = await db.query("select id from ledger_transactions where account_id = $1 order by account_seq desc limit 1", [acc.id]);

const host = new URL(BASE).host;
async function request(path, { cookie, method = "GET", body } = {}) {
  const t0 = performance.now();
  const res = await fetch(BASE + path, {
    method,
    redirect: "manual",
    headers: { cookie: cookie ?? "", origin: BASE, host, "content-type": "application/json", "accept-language": "fr" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const ttfb = performance.now() - t0;
  const text = await res.text();
  return { status: res.status, ttfb, total: performance.now() - t0, text };
}

const pct = (a, p) => Math.round(a.sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(p * a.length))] * 10) / 10;
const assetCache = new Map();
function asset(p) {
  if (!assetCache.has(p)) {
    const file = `.next${p.replace(/^\/_next/, "").split("?")[0]}`;
    const buf = existsSync(file) ? readFileSync(file) : Buffer.alloc(0);
    assetCache.set(p, { raw: buf.length, gzip: buf.length ? gzipSync(buf).length : 0, found: buf.length > 0 });
  }
  return assetCache.get(p);
}
function firstLoad(html) {
  const js = [...new Set([...html.matchAll(/\/_next\/static\/[^"'\s)\\]+?\.js/g)].map((x) => x[0]))];
  const css = [...new Set([...html.matchAll(/\/_next\/static\/[^"'\s)\\]+?\.css/g)].map((x) => x[0]))];
  const sum = (l, k) => l.reduce((s, f) => s + asset(f)[k], 0);
  return { jsFiles: js.length, jsRawKB: Math.round(sum(js, "raw") / 1024), jsGzipKB: Math.round(sum(js, "gzip") / 1024), cssGzipKB: Math.round(sum(css, "gzip") / 1024), htmlKB: Math.round(Buffer.byteLength(html) / 1024) };
}

const op = () => randomUUID();
const steps = [
  ["merchant", "GET /login (page)", () => request("/login"), true],
  ["merchant", "GET /m dashboard (page)", () => request("/m", { cookie: merchant }), true],
  ["merchant", "GET /m/carnet customers (page)", () => request("/m/carnet", { cookie: merchant }), true],
  ["merchant", "GET /m/customers/:id (page)", () => request(`/m/customers/${acc.id}`, { cookie: merchant }), true],
  ["merchant", "GET /api/customers?q= (search)", () => request("/api/customers?q=client%2012", { cookie: merchant })],
  ["merchant", "POST credit", () => request(`/api/accounts/${acc.id}/credit`, { cookie: merchant, method: "POST", body: { amountMinor: 500, operationId: op(), overrideLimit: false, notify: false } })],
  ["merchant", "POST payment", () => request(`/api/accounts/${acc.id}/payment`, { cookie: merchant, method: "POST", body: { amountMinor: 100, method: "cash", operationId: op(), notify: false } })],
  ["merchant", "GET receipt (page)", () => request(`/m/tx/${tx.id}`, { cookie: merchant }), true],
  ["customer", "GET /c balance (page)", () => request("/c", { cookie: customer }), true],
  ["customer", "GET /c/a/:id/history (page)", () => request(`/c/a/${acc.id}/history`, { cookie: customer }), true],
  ["customer", "GET /api/me/accounts", () => request("/api/me/accounts", { cookie: customer })],
  ["admin", "GET /admin (page)", () => request("/admin", { cookie: admin }), true],
  ["admin", "GET /api/admin/search?q=Shop", () => request("/api/admin/search?q=Shop%200500", { cookie: admin })],
  ["admin", "GET /api/admin/merchants/:id", () => request(`/api/admin/merchants/${m.merchant_id}`, { cookie: admin })],
  ["admin", "GET /api/admin/shops/:id", () => request(`/api/admin/shops/${m.shop_id}`, { cookie: admin })],
];

const out = { measuredAt: new Date().toISOString(), base: BASE, runsPerStep: RUNS, environment: "next start (production build) + PostgreSQL 16 local, same laptop as client; no CDN, no TLS, no network latency", steps: [] };
for (const [who, name, fn, page] of steps) {
  const first = await fn(); // warm-up (also the page we inspect)
  const ttfb = [];
  const total = [];
  const statuses = {};
  for (let i = 0; i < RUNS; i++) {
    const r = await fn();
    ttfb.push(r.ttfb);
    total.push(r.total);
    statuses[r.status] = (statuses[r.status] ?? 0) + 1;
  }
  const row = { who, step: name, statuses, ttfbP50: pct(ttfb, 0.5), ttfbP95: pct(ttfb, 0.95), totalP50: pct(total, 0.5), totalP95: pct(total, 0.95), ...(page ? firstLoad(first.text) : {}) };
  out.steps.push(row);
  process.stdout.write(`${JSON.stringify(row)}\n`);
}
const allJs = [...assetCache.values()];
out.missingAssets = allJs.filter((a) => !a.found).length;
writeFileSync("docs/perf/phase16-http.json", `${JSON.stringify(out, null, 2)}\n`);
await db.end();
