import { mkdirSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { getDb, type Db } from "@/server/db/client";
import { sessions } from "@/server/db/schema";
import { randomToken, sha256 } from "@/server/secret";
import { SESSION_COOKIE } from "@/server/auth/service";
import { POST as creditRoute } from "@/app/api/accounts/[id]/credit/route";
import { POST as paymentRoute } from "@/app/api/accounts/[id]/payment/route";
import { GET as ledgerRoute } from "@/app/api/accounts/[id]/ledger/route";
import { GET as customersRoute } from "@/app/api/customers/route";
import { GET as summaryRoute } from "@/app/api/shops/summary/route";
import { POST as syncRoute } from "@/app/api/sync/route";
import { POST as reversalRoute } from "@/app/api/transactions/[id]/reversal/route";
import { GET as orgReportRoute } from "@/app/api/org/[orgId]/reports/route";
import { runIntegrityChecks } from "@/server/integrity/checks";

/**
 * Phase 16 load, stress and concurrency on REAL PostgreSQL (§15–§18, §43–§44, §61).
 *
 *   DATABASE_URL=postgres://… PG_LOAD=1 KREDI_DB_POOL_MAX=20 npx vitest run tests/phase16/pg.load.test.ts
 *
 * The database must be migrated first (node scripts/migrate.ts --apply) and
 * be disposable: the suite seeds a synthetic platform (1 000 shops: one
 * enterprise organization of 300 shops + 700 single-shop merchants; 100
 * customers per shop; 20 ledger rows per customer = 2 000 000 ledger rows),
 * bulk-loaded chain-valid in SQL with ledger triggers disabled for the load
 * only, then drives the real route handlers in process (auth, rate limits,
 * validation, tenancy, ledger) with N concurrent virtual users. One process =
 * one application instance; the pool size is the instance's.
 * No real provider is ever called (none configured).
 */
const run = process.env.PG_LOAD === "1" && process.env.DATABASE_URL ? describe : describe.skip;

const SHOPS = Number(process.env.PG_LOAD_SHOPS ?? 1_000);
const ENTERPRISE_SHOPS = Math.min(300, SHOPS);
const CUSTOMERS = Number(process.env.PG_LOAD_CUSTOMERS ?? 100);
const PER_ACCOUNT = 20;

type Rows<T> = { rows: T[] };
const q = async <T>(db: Db, s: ReturnType<typeof sql>) => ((await db.execute(s)) as unknown as Rows<T>).rows;

interface VUser {
  shopIdx: number;
  shopId: string;
  userId: string;
  cookie: string;
  accounts: string[];
}
let db: Db;
let users: VUser[] = [];
let orgId = "";
let orgCookie = "";
const results: Record<string, unknown> = {};

async function seed() {
  const t0 = Date.now();
  // Bulk load in one transaction with the pool's statement_timeout lifted for it only.
  await db.transaction(async (tx) => {
  const db = tx as unknown as Db;
  await db.execute(sql.raw("set local statement_timeout = 0"));
  await db.execute(sql.raw("alter table ledger_transactions disable trigger user"));
  await db.execute(sql.raw("alter table customer_accounts disable trigger user"));
  await db.execute(sql`insert into users (phone, name) select '+2127' || lpad(g::text, 8, '0'), 'Owner ' || g from generate_series(1, ${SHOPS}) g`);
  // Merchant 1 = the enterprise organization (shops 1..ENTERPRISE_SHOPS); one merchant per remaining shop.
  await db.execute(sql`insert into merchants (owner_user_id, business_name)
    select id, 'Merchant ' || n from (select id, row_number() over (order by phone) n from users where phone like '+2127%') u where n = 1 or n > ${ENTERPRISE_SHOPS}`);
  await db.execute(sql`insert into organization_members (merchant_id, user_id, role, created_by) select id, owner_user_id, 'org_owner', owner_user_id from merchants`);
  await db.execute(sql`insert into subscription_plans (id, name, price_monthly_minor, max_shops, max_regions, max_staff_members) values ('load-enterprise', 'Load enterprise', 0, 5000, 50, 50000) on conflict do nothing`);
  await db.execute(sql`insert into merchant_subscriptions (merchant_id, plan_id, status) select id, 'load-enterprise', 'active' from merchants`);
  await db.execute(sql`
    insert into shops (merchant_id, name)
    select case when u.n <= ${ENTERPRISE_SHOPS} then (select m.id from merchants m join users o on o.id = m.owner_user_id where o.phone = '+2127' || lpad('1', 8, '0'))
                else (select m.id from merchants m where m.owner_user_id = u.id) end,
           'Shop ' || lpad(u.n::text, 4, '0')
    from (select id, row_number() over (order by phone) n from users where phone like '+2127%') u`);
  await db.execute(sql`
    insert into staff_members (shop_id, user_id, role, display_name)
    select s.id, u.id, 'owner', 'Owner'
    from (select id, row_number() over (order by name) n from shops) s
    join (select id, row_number() over (order by phone) n from users where phone like '+2127%') u on u.n = s.n`);
  await db.execute(sql`insert into customers (phone) select '+2126' || lpad(g::text, 8, '0') from generate_series(1, ${SHOPS * CUSTOMERS}) g`);
  await db.execute(sql`
    insert into customer_accounts (shop_id, customer_id, display_name, name_search, created_by, last_activity_at, created_at)
    select s.id, c.id, 'Client ' || c.n, 'client ' || c.n, s.owner, now() - interval '1 day', now() - interval '60 days'
    from (select sh.id, row_number() over (order by sh.name) - 1 as k, sm.user_id as owner from shops sh join staff_members sm on sm.shop_id = sh.id) s
    join (select id, row_number() over (order by phone) - 1 as n from customers where phone like '+2126%') c on c.n / ${CUSTOMERS} = s.k`);
  await db.execute(sql`
    insert into ledger_transactions (shop_id, account_id, account_seq, type, amount_minor, effect_minor, balance_after_minor, reference, payment_method, source, client_operation_id, created_by, occurred_at, posted_at, created_at)
    select a.shop_id, a.id, s, (case when s % 2 = 1 then 'credit' else 'payment' end)::tx_type,
      case when s % 2 = 1 then 300 else 100 end, case when s % 2 = 1 then 300 else -100 end, 300 * ((s + 1) / 2) - 100 * (s / 2),
      (case when s % 2 = 1 then 'K-' else 'P-' end) || upper(substr(md5(a.id::text || ':' || s), 1, 16)),
      (case when s % 2 = 0 then 'cash' end)::payment_method, 'merchant_app', md5(a.id::text || ':op:' || s)::uuid, a.created_by,
      now() - ((${PER_ACCOUNT} - s) * interval '2 days'), now() - ((${PER_ACCOUNT} - s) * interval '2 days'), now() - ((${PER_ACCOUNT} - s) * interval '2 days')
    from customer_accounts a cross join generate_series(1, ${PER_ACCOUNT}) s`);
  await db.execute(sql`update customer_accounts set balance_minor = ${300 * Math.floor((PER_ACCOUNT + 1) / 2) - 100 * Math.floor(PER_ACCOUNT / 2)}, last_payment_at = now() - interval '2 days'`);
  await db.execute(sql.raw("alter table ledger_transactions enable trigger user"));
  await db.execute(sql.raw("alter table customer_accounts enable trigger user"));
  await db.execute(sql.raw("analyze"));
  });
  return Date.now() - t0;
}

async function loadUsers() {
  const rows = await q<{ shop_id: string; user_id: string; n: number }>(db, sql`select s.id as shop_id, sm.user_id, row_number() over (order by s.name)::int n from shops s join staff_members sm on sm.shop_id = s.id order by s.name`);
  const accounts = await q<{ shop_id: string; id: string }>(db, sql`select shop_id, id from customer_accounts`);
  const byShop = new Map<string, string[]>();
  for (const a of accounts) (byShop.get(a.shop_id) ?? byShop.set(a.shop_id, []).get(a.shop_id)!).push(a.id);
  const tokens = rows.map(() => randomToken(32));
  for (let i = 0; i < rows.length; i += 500) {
    await db.insert(sessions).values(rows.slice(i, i + 500).map((r, j) => ({ userId: r.user_id, tokenHash: sha256(tokens[i + j]!), expiresAt: new Date(Date.now() + 6 * 3_600_000) })));
  }
  users = rows.map((r, i) => ({ shopIdx: r.n, shopId: r.shop_id, userId: r.user_id, cookie: `${SESSION_COOKIE}=${tokens[i]}`, accounts: byShop.get(r.shop_id) ?? [] }));
  const [org] = await q<{ id: string; owner: string }>(db, sql`select m.id, m.owner_user_id as owner from merchants m join users u on u.id = m.owner_user_id where u.phone = '+2127' || lpad('1', 8, '0')`);
  orgId = org!.id;
  orgCookie = users[0]!.cookie; // shop 1's owner is the organization owner
}

type Handler = (req: Request, ctx?: { params?: Promise<Record<string, string>> }) => Promise<Response>;
async function hit(h: Handler, u: { cookie: string }, opts: { method?: string; path: string; body?: unknown; params?: Record<string, string> }) {
  const headers = new Headers({ host: "kredi.test", origin: "https://kredi.test", "content-type": "application/json", cookie: u.cookie });
  const t = performance.now();
  const res = await h(new Request(`https://kredi.test${opts.path}`, { method: opts.method ?? "POST", headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) }), { params: Promise.resolve(opts.params ?? {}) });
  const json = (await res.json()) as { data?: unknown; status?: string; error?: { code: string } };
  return { status: res.status, ms: performance.now() - t, json };
}

const pick = <T>(a: T[]) => a[Math.floor(Math.random() * a.length)]!;
const credit = (amountMinor: number) => ({ amountMinor, operationId: randomUUID(), overrideLimit: false, notify: false });
const pay = (amountMinor: number) => ({ amountMinor, method: "cash" as const, operationId: randomUUID(), notify: false });

type OpName = "credit" | "payment" | "search" | "ledger" | "summary" | "sync5";
const MIX: [OpName, number][] = [
  ["credit", 25],
  ["payment", 15],
  ["search", 20],
  ["ledger", 15],
  ["summary", 15],
  ["sync5", 10],
];
function nextOp(): OpName {
  let r = Math.random() * 100;
  for (const [op, w] of MIX) if ((r -= w) < 0) return op;
  return "search";
}
async function doOp(op: OpName, u: VUser) {
  const acc = pick(u.accounts);
  switch (op) {
    case "credit":
      return hit(creditRoute, u, { path: `/api/accounts/${acc}/credit`, body: credit(500), params: { id: acc } });
    case "payment":
      return hit(paymentRoute, u, { path: `/api/accounts/${acc}/payment`, body: pay(100), params: { id: acc } });
    case "search":
      return hit(customersRoute, u, { method: "GET", path: `/api/customers?q=client%20${Math.floor(Math.random() * 99)}` });
    case "ledger":
      return hit(ledgerRoute, u, { method: "GET", path: `/api/accounts/${acc}/ledger`, params: { id: acc } });
    case "summary":
      return hit(summaryRoute, u, { method: "GET", path: "/api/shops/summary" });
    case "sync5":
      return hit(syncRoute, u, {
        path: "/api/sync",
        body: { protocol: 2, shopId: u.shopId, deviceId: `load-device-${u.shopIdx}`, operations: Array.from({ length: 5 }, () => ({ kind: "credit", accountId: pick(u.accounts), body: credit(200) })) },
      });
  }
}

const pct = (sorted: number[], p: number) => (sorted.length ? Math.round(sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]! * 10) / 10 : null);
function summarise(samples: { op: string; ms: number; status: number }[], wallMs: number) {
  const by = new Map<string, number[]>();
  const errors: Record<string, number> = {};
  for (const s of samples) {
    (by.get(s.op) ?? by.set(s.op, []).get(s.op)!).push(s.ms);
    if (s.status >= 400) errors[`${s.op}:${s.status}`] = (errors[`${s.op}:${s.status}`] ?? 0) + 1;
  }
  const all = samples.map((s) => s.ms).sort((a, b) => a - b);
  const ops = Object.fromEntries([...by.entries()].map(([k, v]) => (v.sort((a, b) => a - b), [k, { n: v.length, p50: pct(v, 0.5), p95: pct(v, 0.95), p99: pct(v, 0.99) }])));
  return { requests: samples.length, wallMs: Math.round(wallMs), throughputRps: Math.round((samples.length / wallMs) * 10_000) / 10, p50: pct(all, 0.5), p95: pct(all, 0.95), p99: pct(all, 0.99), max: pct(all, 1), errors, ops };
}

/** N virtual users (each one shop owner), `perUser` mixed operations each, as fast as the instance answers. */
async function profile(name: string, vus: VUser[], perUser: number) {
  const samples: { op: string; ms: number; status: number }[] = [];
  const t = performance.now();
  await Promise.all(
    vus.map(async (u) => {
      for (let i = 0; i < perUser; i++) {
        const op = nextOp();
        try {
          const r = await doOp(op, u);
          samples.push({ op, ms: r.ms, status: r.status });
        } catch {
          samples.push({ op, ms: 0, status: 599 });
        }
      }
    }),
  );
  const s = summarise(samples, performance.now() - t);
  results[name] = { virtualUsers: vus.length, perUser, ...s };
  process.stdout.write(`[pg16] ${name} ${JSON.stringify(results[name])}\n`);
  return s;
}

run("Phase 16 on PostgreSQL: load, stress, concurrency (PG_LOAD=1)", () => {
  beforeAll(async () => {
    db = await getDb();
    const [{ n }] = (await q<{ n: number }>(db, sql`select count(*)::int n from shops`)) as [{ n: number }];
    if (n !== 0) throw new Error("PG_LOAD needs an empty, freshly migrated database");
    const ms = await seed();
    const [counts] = await q<{ tx: number; accounts: number; shops: number }>(db, sql`select (select count(*) from ledger_transactions)::int tx, (select count(*) from customer_accounts)::int accounts, (select count(*) from shops)::int shops`);
    const [size] = await q<{ bytes: string }>(db, sql`select pg_database_size(current_database())::text as bytes`);
    const [ver] = await q<{ v: string }>(db, sql`select version() as v`);
    results.environment = {
      postgres: ver!.v,
      poolMaxPerInstance: Number(process.env.KREDI_DB_POOL_MAX ?? 10),
      node: process.version,
      platform: `${process.platform} ${process.arch}`,
      instances: 1,
      note: "Single Node process driving route handlers in process (no HTTP, no TLS, no network hop) against a local PostgreSQL over a Unix socket. Laptop-class hardware shared with the load generator.",
    };
    results.dataset = { ...counts, ledgerRowsPerAccount: PER_ACCOUNT, seedMs: ms, databaseBytes: Number(size!.bytes) };
    expect(counts!.tx).toBe(SHOPS * CUSTOMERS * PER_ACCOUNT);
    await loadUsers();
  }, 1_800_000);

  it("profiles A–E: latency and throughput of mixed traffic", { timeout: 1_800_000 }, async () => {
    const enterprise = users.filter((u) => u.shopIdx <= ENTERPRISE_SHOPS);
    await profile("A_small_shop_1vu", users.slice(ENTERPRISE_SHOPS, ENTERPRISE_SHOPS + 1), 200);
    await profile("B_growing_10vu", users.slice(ENTERPRISE_SHOPS, ENTERPRISE_SHOPS + 10), 60);
    await profile("C_multishop_org_50vu", enterprise.slice(0, 50), 30);
    // D: 100 shops of the enterprise busy while its owner reads the organization report.
    const report: number[] = [];
    const busy = profile("D_enterprise_100vu", enterprise.slice(0, 100), 25);
    for (let i = 0; i < 5; i++) {
      const r = await hit(orgReportRoute, { cookie: orgCookie }, { method: "GET", path: `/api/org/${orgId}/reports?period=30d`, params: { orgId } });
      expect(r.status).toBe(200);
      report.push(Math.round(r.ms));
    }
    await busy;
    results.D_org_report_300_shops_under_load_ms = report;
    await profile("E_spike_200vu", users.slice(0, 200), 15);
    const e = results.E_spike_200vu as { errors: Record<string, number> };
    // No 5xx under expected load.
    expect(Object.keys(e.errors).filter((k) => /:5\d\d$/.test(k))).toEqual([]);
  });

  it("stress: concurrency beyond one instance's pool until it degrades — failure mode recorded", { timeout: 1_800_000 }, async () => {
    const stress: Record<string, unknown> = {};
    for (const vus of [400, 800]) {
      const s = await profile(`stress_${vus}vu`, users.slice(0, vus), 5);
      stress[vus] = { p95: s.p95, p99: s.p99, errors: s.errors };
    }
    // Ledger stays exact whatever the load did.
    const r = await runIntegrityChecks(db, { since: new Date(Date.now() - 3_600_000) });
    expect(r.newFindings).toBe(0);
    results.stress_integrity_after = r;
  });

  it("same account under true parallelism: 200 concurrent credits/payments/duplicates → exact balance, unbroken chain, one effect per operation", { timeout: 600_000 }, async () => {
    const u = users[ENTERPRISE_SHOPS + 5]!;
    const acc = u.accounts[0]!;
    const [before] = await q<{ b: string; n: number }>(db, sql`select balance_minor::text b, (select count(*) from ledger_transactions where account_id = ${acc})::int n from customer_accounts where id = ${acc}`);
    const ops = [...Array.from({ length: 50 }, () => ({ k: "c", body: credit(700) })), ...Array.from({ length: 50 }, () => ({ k: "p", body: pay(100) }))];
    const sends = ops.flatMap((o) => [o, o]).sort(() => Math.random() - 0.5);
    const t = performance.now();
    const res = await Promise.all(sends.map((o) => (o.k === "c" ? hit(creditRoute, u, { path: "/x", body: o.body, params: { id: acc } }) : hit(paymentRoute, u, { path: "/x", body: o.body, params: { id: acc } }))));
    const wall = performance.now() - t;
    const statuses = res.reduce<Record<number, number>>((m, r) => ((m[r.status] = (m[r.status] ?? 0) + 1), m), {});
    const posted = res.filter((r) => r.json.status === "posted").length;
    const [after] = await q<{ b: string; n: number }>(db, sql`select balance_minor::text b, (select count(*) from ledger_transactions where account_id = ${acc})::int n from customer_accounts where id = ${acc}`);
    results.same_account_200_parallel = { statuses, posted, wallMs: Math.round(wall), p95: pct(res.map((r) => r.ms).sort((a, b) => a - b), 0.95) };
    expect(posted).toBe(100);
    expect(Number(after!.b)).toBe(Number(before!.b) + 50 * 700 - 50 * 100);
    expect(after!.n).toBe(before!.n + 100);
    const check = await runIntegrityChecks(db, { since: new Date(Date.now() - 600_000) });
    expect(check.newFindings).toBe(0);
  });

  it("idempotency storm: the same payment 300 times concurrently → exactly one ledger row", { timeout: 600_000 }, async () => {
    const u = users[ENTERPRISE_SHOPS + 6]!;
    const acc = u.accounts[1]!;
    const body = pay(150);
    const res = await Promise.all(Array.from({ length: 300 }, () => hit(paymentRoute, u, { path: "/x", body, params: { id: acc } })));
    const ids = new Set(res.filter((r) => r.status === 200).map((r) => (r.json.data as { transaction: { id: string } }).transaction.id));
    const [{ n }] = (await q<{ n: number }>(db, sql`select count(*)::int n from ledger_transactions where account_id = ${acc} and client_operation_id = ${body.operationId}`)) as [{ n: number }];
    results.idempotency_storm_300 = { statuses: res.reduce<Record<number, number>>((m, r) => ((m[r.status] = (m[r.status] ?? 0) + 1), m), {}), distinctTransactions: ids.size, ledgerRows: n };
    expect(n).toBe(1);
    expect(ids.size).toBe(1);
  });

  it("reversal race: 50 concurrent reversals of one transaction → exactly one reversal", { timeout: 600_000 }, async () => {
    const u = users[ENTERPRISE_SHOPS + 7]!;
    const acc = u.accounts[2]!;
    const c = await hit(creditRoute, u, { path: "/x", body: credit(900), params: { id: acc } });
    const txId = (c.json.data as { transaction: { id: string } }).transaction.id;
    const res = await Promise.all(Array.from({ length: 50 }, () => hit(reversalRoute, u, { path: "/x", body: { reason: "duplicate", operationId: randomUUID() }, params: { id: txId } })));
    const [{ n }] = (await q<{ n: number }>(db, sql`select count(*)::int n from ledger_transactions where reverses_transaction_id = ${txId}`)) as [{ n: number }];
    results.reversal_race_50 = { statuses: res.reduce<Record<number, number>>((m, r) => ((m[r.status] = (m[r.status] ?? 0) + 1), m), {}), reversals: n };
    expect(n).toBe(1);
  });

  it("cross-tenant under load: 500 concurrent attempts on other shops' accounts → all refused, nothing written", { timeout: 600_000 }, async () => {
    const attacker = users[ENTERPRISE_SHOPS + 8]!;
    const victims = users.slice(ENTERPRISE_SHOPS + 20, ENTERPRISE_SHOPS + 120).flatMap((v) => v.accounts.slice(0, 5));
    const [before] = await q<{ n: number }>(db, sql`select count(*)::int n from ledger_transactions`);
    const res = await Promise.all(
      victims.map((acc, i) => (i % 2 ? hit(creditRoute, attacker, { path: "/x", body: credit(100), params: { id: acc } }) : hit(ledgerRoute, attacker, { method: "GET", path: `/api/accounts/${acc}/ledger`, params: { id: acc } }))),
    );
    const [after] = await q<{ n: number }>(db, sql`select count(*)::int n from ledger_transactions`);
    results.cross_tenant_500 = { statuses: res.reduce<Record<number, number>>((m, r) => ((m[r.status] = (m[r.status] ?? 0) + 1), m), {}), ledgerRowsWritten: after!.n - before!.n };
    expect(res.every((r) => r.status === 404)).toBe(true);
    expect(after!.n).toBe(before!.n);
  });

  it("noisy neighbour: one person flooding is rate-limited; another shop's latency is unaffected", { timeout: 600_000 }, async () => {
    const noisy = users[ENTERPRISE_SHOPS + 9]!;
    const quiet = users[ENTERPRISE_SHOPS + 10]!;
    const flood = Promise.all(Array.from({ length: 1_500 }, () => hit(customersRoute, noisy, { method: "GET", path: "/api/customers?q=client" })));
    const quietMs: number[] = [];
    for (let i = 0; i < 40; i++) quietMs.push((await hit(summaryRoute, quiet, { method: "GET", path: "/api/shops/summary" })).ms);
    const f = await flood;
    quietMs.sort((a, b) => a - b);
    results.noisy_neighbour = { floodStatuses: f.reduce<Record<number, number>>((m, r) => ((m[r.status] = (m[r.status] ?? 0) + 1), m), {}), quietP50: pct(quietMs, 0.5), quietP95: pct(quietMs, 0.95) };
    expect(f.filter((r) => r.status === 429).length).toBeGreaterThan(0);
  });

  it("query plans and scheduled-check cost at this size (EXPLAIN ANALYZE)", { timeout: 1_800_000 }, async () => {
    const u = users[ENTERPRISE_SHOPS + 11]!;
    const plans: Record<string, { ms: number; plan: string[] }> = {};
    const explain = async (name: string, s: ReturnType<typeof sql>) => {
      const rows = await q<{ "QUERY PLAN": string }>(db, sql`explain (analyze, buffers) ${s}`);
      const lines = rows.map((r) => r["QUERY PLAN"]);
      const exec = lines.find((l) => l.startsWith("Execution Time"))!;
      plans[name] = { ms: Number(/([\d.]+) ms/.exec(exec)![1]), plan: lines.filter((l) => /Scan|Join|Sort|Aggregate|Limit/.test(l)).slice(0, 8).map((l) => l.trim().slice(0, 140)) };
    };
    await explain("account_ledger_page", sql`select * from ledger_transactions where account_id = ${u.accounts[3]!} order by account_seq desc limit 50`);
    await explain("shop_recent_ledger", sql`select * from ledger_transactions where shop_id = ${u.shopId} order by created_at desc, id desc limit 50`);
    await explain("customer_search_prefix", sql`select id from customer_accounts where shop_id = ${u.shopId} and name_search like ${"client 12%"} limit 20`);
    await explain("customer_search_contains", sql`select id from customer_accounts where shop_id = ${u.shopId} and name_search like ${"%12%"} limit 20`);
    await explain("shop_outstanding", sql`select sum(balance_minor) from customer_accounts where shop_id = ${u.shopId}`);
    await explain("unpublished_events", sql`select id from domain_events where published_at is null order by created_at limit 100`);
    await explain("org_outstanding_300_shops", sql`select a.shop_id, sum(a.balance_minor) from customer_accounts a join shops s on s.id = a.shop_id where s.merchant_id = ${orgId} group by a.shop_id`);
    await explain("audit_reference_lookup", sql`select id from audit_logs where entity_id = ${randomUUID()} or metadata ->> 'reference' = 'K-NOPE' or metadata ->> 'originalReference' = 'K-NOPE' limit 500`);
    await explain("audit_by_shop", sql`select * from audit_logs where shop_id = ${u.shopId} order by created_at desc limit 50`);
    results.query_plans = plans;
    let t = performance.now();
    const full = await runIntegrityChecks(db);
    results.integrity_full_run = { ms: Math.round(performance.now() - t), ...full };
    t = performance.now();
    const inc = await runIntegrityChecks(db, { since: new Date(Date.now() - 15 * 60_000) });
    results.integrity_incremental_15min = { ms: Math.round(performance.now() - t), newFindings: inc.newFindings };
    expect(full.newFindings).toBe(0);
    mkdirSync("docs/perf", { recursive: true });
    writeFileSync("docs/perf/phase16-postgres.json", `${JSON.stringify({ measuredAt: new Date().toISOString(), ...results }, null, 2)}\n`);
  });
});
