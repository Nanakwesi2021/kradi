import { mkdirSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import { loadMerchantContext } from "@/server/auth/context";
import { searchAccounts } from "@/server/domain/customers";
import { checkAccount } from "@/server/domain/reconciliation";
import { orgContext } from "@/server/org/scope";
import { myShops } from "@/server/org/shops";
import { orgAudit, orgReport } from "@/server/org/reports";
import { freshDb, merchantWithShop } from "../helpers";
import { enterprisePlan } from "./world";

/**
 * Phase 13 §56, §77 scale measurements. PERF=1 only:
 *   PERF=1 npx vitest run tests/phase13/perf.test.ts
 * One organization with N shops (1 / 10 / 100 / 1 000), each with 20
 * customers and 10 ledger rows per customer, bulk-loaded chain-valid in SQL
 * (ledger triggers disabled for the load only), sampled accounts reconciled
 * before measuring. PGlite in process on a laptop: relative numbers.
 */
const run = process.env.PERF === "1" ? describe : describe.skip;
const SCALES = [1, 10, 100, 1_000];
const CUSTOMERS = 20;
const PER_ACCOUNT = 10;

async function load(db: Db, merchantId: string, ownerId: string, firstShopId: string, shops: number) {
  await db.execute(sql.raw("alter table ledger_transactions disable trigger user"));
  await db.execute(sql.raw("alter table customer_accounts disable trigger user"));
  if (shops > 1) await db.execute(sql`insert into shops (merchant_id, name) select ${merchantId}, 'Shop ' || lpad(g::text, 4, '0') from generate_series(2, ${shops}) g`);
  await db.execute(sql`insert into staff_members (shop_id, user_id, role, display_name) select id, ${ownerId}, 'owner', 'Owner' from shops where merchant_id = ${merchantId} and id <> ${firstShopId}`);
  await db.execute(sql`insert into customers (phone) select '+2126' || lpad((80000000 + g)::text, 8, '0') from generate_series(1, ${shops * CUSTOMERS}) g`);
  await db.execute(sql`
    insert into customer_accounts (shop_id, customer_id, display_name, name_search, created_by, last_activity_at)
    select s.id, c.id, 'Client ' || c.n, 'client ' || c.n, ${ownerId}, now()
    from (select id, row_number() over (order by created_at, id) - 1 as k from shops where merchant_id = ${merchantId}) s
    join (select id, row_number() over (order by phone) - 1 as n from customers where phone like '+21268%') c on c.n / ${CUSTOMERS} = s.k`);
  await db.execute(sql`
    insert into ledger_transactions (shop_id, account_id, account_seq, type, amount_minor, effect_minor, balance_after_minor, reference, payment_method, source, client_operation_id, created_by, occurred_at, posted_at, created_at)
    select a.shop_id, a.id, s, (case when s % 2 = 1 then 'credit' else 'payment' end)::tx_type,
      case when s % 2 = 1 then 300 else 100 end, case when s % 2 = 1 then 300 else -100 end, 300 * ((s + 1) / 2) - 100 * (s / 2),
      (case when s % 2 = 1 then 'K-' else 'P-' end) || upper(substr(md5(a.id::text || ':' || s), 1, 16)),
      (case when s % 2 = 0 then 'cash' end)::payment_method, 'merchant_app', md5(a.id::text || ':op:' || s), ${ownerId},
      now() - (s * interval '3 hours'), now() - (s * interval '3 hours'), now() - (s * interval '3 hours')
    from customer_accounts a join shops sh on sh.id = a.shop_id and sh.merchant_id = ${merchantId}
    cross join generate_series(1, ${PER_ACCOUNT}) s`);
  await db.execute(sql`update customer_accounts set balance_minor = 300 * ((${PER_ACCOUNT} + 1) / 2) - 100 * (${PER_ACCOUNT} / 2) where shop_id in (select id from shops where merchant_id = ${merchantId})`);
  for (let i = 0; i < 50; i++) await db.execute(sql`insert into audit_logs (shop_id, actor_user_id, action, entity_type) select id, ${ownerId}, 'staff.added', 'staff_member' from shops where merchant_id = ${merchantId} limit 20`);
  await db.execute(sql.raw("alter table ledger_transactions enable trigger user"));
  await db.execute(sql.raw("alter table customer_accounts enable trigger user"));
  await db.execute(sql.raw("analyze"));
}

async function time<T>(fn: () => Promise<T>, runs = 5) {
  await fn();
  const ms: number[] = [];
  for (let i = 0; i < runs; i++) {
    const s = performance.now();
    await fn();
    ms.push(performance.now() - s);
  }
  ms.sort((a, b) => a - b);
  const r = (x: number) => Math.round(x * 10) / 10;
  return { medianMs: r(ms[Math.floor(ms.length / 2)]!), maxMs: r(ms[ms.length - 1]!) };
}

run("Phase 13 organization scale (PERF=1)", () => {
  const results: Record<string, unknown>[] = [];
  for (const shops of SCALES) {
    it(`${shops} shop(s)`, { timeout: 1_800_000 }, async () => {
      const db = await freshDb();
      const { owner, ctx } = await merchantWithShop(db, "Perf Org", null);
      await enterprisePlan(db, ctx.shop.merchantId, { maxShops: 2_000 });
      const t0 = performance.now();
      await load(db, ctx.shop.merchantId, owner.userId, ctx.shop.id, shops);
      const loadMs = Math.round(performance.now() - t0);
      const n = ((await db.execute(sql`select count(*)::int n from ledger_transactions`)) as unknown as { rows: { n: number }[] }).rows[0]!.n;
      expect(n).toBe(shops * CUSTOMERS * PER_ACCOUNT);
      const sample = ((await db.execute(sql`select id, shop_id as "shopId", balance_minor as "balanceMinor" from customer_accounts order by random() limit 20`)) as unknown as { rows: { id: string; shopId: string; balanceMinor: number }[] }).rows;
      for (const a of sample) expect((await checkAccount(db, { ...a, balanceMinor: Number(a.balanceMinor) })).result).toBe("match");
      const org = await orgContext(db, owner, ctx.shop.merchantId);
      const report = await orgReport(db, org, { period: "30d" });
      // Aggregation stays exact at scale.
      const [direct] = ((await db.execute(sql`select coalesce(sum(balance_minor),0)::text s from customer_accounts`)) as unknown as { rows: { s: string }[] }).rows;
      expect(report.totals.outstandingMinor).toBe(Number(direct!.s));
      expect(report.shops).toHaveLength(shops);
      const row = {
        shops,
        ledgerRows: n,
        loadMs,
        shopSwitcherList: await time(() => myShops(db, owner)),
        merchantContext: await time(() => loadMerchantContext(db, owner)),
        orgScopeResolution: await time(() => orgContext(db, owner, ctx.shop.merchantId)),
        orgReport30d: await time(() => orgReport(db, org, { period: "30d" }), 3),
        orgReportOneShop: await time(() => orgReport(db, org, { period: "30d", shopId: ctx.shop.id }), 3),
        orgAudit: await time(() => orgAudit(db, org), 3),
        scopedCustomerSearch: await time(() => searchAccounts(db, ctx, { q: "client 1", limit: 20 })),
      };
      results.push(row);
      process.stdout.write(`[perf13] ${JSON.stringify(row)}\n`);
      if (shops === SCALES[SCALES.length - 1]) {
        mkdirSync("docs/perf", { recursive: true });
        writeFileSync("docs/perf/phase13-organizations.json", `${JSON.stringify({ measuredAt: new Date().toISOString(), engine: "PGlite (in-process)", customersPerShop: CUSTOMERS, rowsPerCustomer: PER_ACCOUNT, results }, null, 2)}\n`);
      }
    });
  }
});
