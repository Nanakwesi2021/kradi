import { mkdirSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import { searchMerchants, merchantDetail } from "@/server/admin/merchants";
import { searchCustomers } from "@/server/admin/customers";
import { searchTransactions } from "@/server/admin/transactions";
import { globalSearch } from "@/server/admin/search";
import { platformHealth } from "@/server/admin/health";
import { runReport } from "@/server/reporting";
import { adminSession, freshDb } from "../helpers";

/**
 * Phase 7 §69 admin scale measurements. Run with PERF=1 (skipped otherwise):
 *   PERF=1 npx vitest run tests/perf/admin-scale.test.ts
 * Tests admin queries against 1k / 10k / 100k merchants and up to 1M transactions.
 */
const SCALES = [
  { merchants: 1_000, transactions: 10_000 },
  { merchants: 10_000, transactions: 100_000 },
  { merchants: 100_000, transactions: 1_000_000 },
];

const run = process.env.PERF === "1" ? describe : describe.skip;
const rowsOf = <T,>(r: unknown) => (r as { rows: T[] }).rows as [T, ...T[]];

async function loadAdminData(db: Db, numMerchants: number, numTransactions: number) {
  await db.execute(sql.raw("alter table ledger_transactions disable trigger user"));
  await db.execute(sql.raw("alter table customer_accounts disable trigger user"));
  await db.execute(sql.raw("alter table shops disable trigger user"));
  await db.execute(sql.raw("alter table merchants disable trigger user"));
  await db.execute(sql.raw("alter table users disable trigger user"));

  // 1. Users for merchant owners
  await db.execute(sql`
    insert into users (phone, name, locale, status)
    select '+2126' || lpad((10000000 + g)::text, 8, '0'), 'Owner ' || g, 'fr', 'active'
    from generate_series(1, ${numMerchants}) g
  `);

  // 2. Merchants
  await db.execute(sql`
    insert into merchants (owner_user_id, business_name, status, created_at, updated_at)
    select u.id, (case when g % 2 = 0 then 'Epicerie ' else 'Hanout ' end) || g, 'active', now(), now()
    from (select id, row_number() over (order by phone) g from users where phone like '+21261%') u
  `);

  // 3. Shops (1 per merchant)
  await db.execute(sql`
    insert into shops (merchant_id, name, address_area, currency, timezone, status, created_at, updated_at)
    select m.id, 'Boutique ' || m.business_name, 'Quartier ' || (row_number() over (order by m.id) % 20), 'MAD', 'Africa/Casablanca', 'active', now(), now()
    from merchants m
  `);

  // 4. Staff members (owner is owner in staff_members)
  await db.execute(sql`
    insert into staff_members (shop_id, user_id, role, display_name, status)
    select s.id, m.owner_user_id, 'owner', 'Propriétaire', 'active'
    from shops s
    join merchants m on m.id = s.merchant_id
  `);

  // 5. Customers & Customer Accounts (1 per merchant for scale)
  await db.execute(sql`
    insert into customers (phone)
    select '+2126' || lpad((30000000 + g)::text, 8, '0')
    from generate_series(1, ${numMerchants}) g
  `);

  await db.execute(sql`
    insert into customer_accounts (shop_id, customer_id, display_name, name_search, created_by, last_activity_at)
    select s.id, c.id, 'Client Benali ' || row_number() over (order by c.phone), 'client benali ' || row_number() over (order by c.phone), s.merchant_id, now()
    from shops s
    join (select id, phone, row_number() over (order by phone) rn from customers where phone like '+21263%') c
      on c.rn = (select row_number() over (order by id) from shops s2 where s2.id = s.id)
  `);

  // 6. Ledger transactions
  const txPerAccount = Math.max(1, Math.floor(numTransactions / numMerchants));
  await db.execute(sql`
    insert into ledger_transactions
      (shop_id, account_id, account_seq, type, amount_minor, effect_minor, balance_after_minor, reference,
       source, client_operation_id, created_by, occurred_at, posted_at, created_at)
    select a.shop_id, a.id, s,
      (case when s % 2 = 1 then 'credit' else 'payment' end)::tx_type,
      case when s % 2 = 1 then 20000 else 10000 end,
      case when s % 2 = 1 then 20000 else -10000 end,
      20000 * ((s + 1) / 2) - 10000 * (s / 2),
      (case when s % 2 = 1 then 'K-' else 'P-' end) || upper(substr(md5(a.id::text || ':' || s), 1, 16)),
      'merchant_app', md5(a.id::text || ':op:' || s), a.created_by, t.ts, t.ts, t.ts
    from customer_accounts a
    cross join generate_series(1, ${txPerAccount}) s
    cross join lateral (select now() - (s * interval '10 minutes') ts) t
  `);

  // 7. Update balances
  await db.execute(sql`
    update customer_accounts set balance_minor = 20000 * ((${txPerAccount} + 1) / 2) - 10000 * (${txPerAccount} / 2)
  `);

  await db.execute(sql.raw("alter table ledger_transactions enable trigger user"));
  await db.execute(sql.raw("alter table customer_accounts enable trigger user"));
  await db.execute(sql.raw("alter table shops enable trigger user"));
  await db.execute(sql.raw("alter table merchants enable trigger user"));
  await db.execute(sql.raw("alter table users enable trigger user"));
  await db.execute(sql.raw("analyze"));
  return txPerAccount;
}

async function time<T>(fn: () => Promise<T>, runs = 5): Promise<{ medianMs: number; p95Ms: number; maxMs: number }> {
  await fn(); // warm-up
  const ms: number[] = [];
  for (let i = 0; i < runs; i++) {
    const s = performance.now();
    await fn();
    ms.push(performance.now() - s);
  }
  ms.sort((a, b) => a - b);
  const r = (x: number) => Math.round(x * 10) / 10;
  return {
    medianMs: r(ms[Math.floor(ms.length / 2)]!),
    p95Ms: r(ms[Math.min(ms.length - 1, Math.ceil(ms.length * 0.95) - 1)]!),
    maxMs: r(ms[ms.length - 1]!),
  };
}

run("admin scale (PERF=1)", () => {
  const results: Record<string, unknown>[] = [];

  for (const scale of SCALES) {
    it(`${scale.merchants} merchants / ${scale.transactions} transactions`, async () => {
      const db = await freshDb();
      const loadStart = performance.now();
      const perAccount = await loadAdminData(db, scale.merchants, scale.transactions);
      const loadMs = Math.round(performance.now() - loadStart);

      const [{ n: txCount }] = rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int n from ledger_transactions`));
      expect(txCount).toBe(scale.merchants * perAccount);

      const { actor } = await adminSession(db, "platform_owner", { stepUp: true });

      // Samples for query lookup
      const [sampleMerchant] = rowsOf<{ id: string; name: string }>(
        await db.execute(sql`select id, business_name as name from merchants limit 1`)
      );
      const [sampleOwner] = rowsOf<{ phone: string }>(
        await db.execute(sql`select phone from users where phone like '+21261%' limit 1`)
      );
      const [sampleCustomer] = rowsOf<{ phone: string }>(
        await db.execute(sql`select phone from customers where phone like '+21263%' limit 1`)
      );
      const [sampleTx] = rowsOf<{ ref: string }>(
        await db.execute(sql`select reference as ref from ledger_transactions limit 1`)
      );

      // Deep cursor walks
      const deepMerchants = async () => {
        let cursor: string | null = null;
        for (let i = 0; i < 5; i++) {
          const res = await searchMerchants(db, actor, { cursor, limit: 20 });
          cursor = res.next;
          if (!cursor) break;
        }
      };

      const deepTransactions = async () => {
        let cursor: string | null = null;
        for (let i = 0; i < 5; i++) {
          const res = await searchTransactions(db, actor, { cursor, limit: 20 });
          cursor = res.next;
          if (!cursor) break;
        }
      };

      const m = {
        merchantSearchByName: await time(() => searchMerchants(db, actor, { q: sampleMerchant.name })),
        merchantSearchByNamePrefix: await time(() => searchMerchants(db, actor, { q: "Epicerie 1" })),
        merchantSearchByPhone: await time(() => searchMerchants(db, actor, { q: sampleOwner.phone })),
        merchantListFirstPage: await time(() => searchMerchants(db, actor, { limit: 20 })),
        merchantList5PagesDeep: await time(deepMerchants),
        merchantDetail: await time(() => merchantDetail(db, actor, sampleMerchant.id)),
        customerSearchByName: await time(() => searchCustomers(db, actor, { q: "Benali 1" })),
        customerSearchByPhone: await time(() => searchCustomers(db, actor, { q: sampleCustomer.phone })),
        transactionSearchByRef: await time(() => searchTransactions(db, actor, { reference: sampleTx.ref })),
        transactionSearchByDateRange: await time(() => searchTransactions(db, actor, { from: "2026-09-01", to: "2026-10-06" })),
        transactionSearch5PagesDeep: await time(deepTransactions),
        reportTransactionVolume: await time(() => runReport(db, actor, "transaction_volume", {})),
        reportOutstandingCredit: await time(() => runReport(db, actor, "outstanding_credit", {})),
        globalSearch: await time(() => globalSearch(db, actor, "Epicerie 1")),
        platformHealth: await time(() => platformHealth(db, actor)),
      };

      results.push({ ...scale, loadMs, timings: m });
      process.stderr.write(`\n[admin-perf] ${JSON.stringify(results[results.length - 1])}\n`);
    }, 900_000);
  }

  it("writes admin scale results", () => {
    mkdirSync("docs/perf", { recursive: true });
    writeFileSync(
      "docs/perf/phase7-scale.json",
      JSON.stringify(
        {
          measuredAt: new Date().toISOString(),
          engine: "PGlite (in-process WASM PostgreSQL 17)",
          node: process.version,
          results,
        },
        null,
        2
      )
    );
    expect(results.length).toBe(SCALES.length);
  });
});
