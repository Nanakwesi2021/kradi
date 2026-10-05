import { mkdirSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import { customerAccounts } from "@/server/db/schema";
import { getAccount, searchAccounts } from "@/server/domain/customers";
import { getMerchantDashboard } from "@/server/domain/dashboard";
import { listAccountLedger, listShopLedger, postCredit, recordPayment } from "@/server/domain/ledger";
import { issueCustomerQr, resolveCustomerQr } from "@/server/domain/qr";
import { checkAccount, runReconciliation } from "@/server/domain/reconciliation";
import { actorFor, freshDb, merchantWithShop, op, grantAdmin } from "../helpers";

/**
 * Phase 4 §42/§51 scale measurements. Run with PERF=1 (skipped otherwise):
 *   PERF=1 npx vitest run tests/perf
 * Fixture data is bulk-loaded in SQL with the ledger triggers disabled for
 * the load only (a chain-valid credit/payment pattern), then every account is
 * reconciled before anything is measured, so the timings are taken on a
 * ledger the integrity checks accept. Timings: PGlite (WASM Postgres) in
 * process on the developer laptop; a networked Postgres adds round-trip time
 * and has a real planner cache, so these are relative, not production SLOs.
 */
const SCALES = [
  { customers: 100, transactions: 1_000 },
  { customers: 1_000, transactions: 10_000 },
  { customers: 10_000, transactions: 100_000 },
];

const run = process.env.PERF === "1" ? describe : describe.skip;
const rowsOf = <T,>(r: unknown) => (r as { rows: T[] }).rows as [T, ...T[]];

async function load(db: Db, shopId: string, userId: string, customers: number, transactions: number) {
  const perAccount = Math.max(1, Math.floor(transactions / customers));
  await db.execute(sql.raw("alter table ledger_transactions disable trigger user"));
  await db.execute(sql.raw("alter table customer_accounts disable trigger user"));
  await db.execute(sql`
    insert into customers (phone)
    select '+2126' || lpad((60000000 + g)::text, 8, '0') from generate_series(1, ${customers}) g`);
  await db.execute(sql`
    insert into customer_accounts (shop_id, customer_id, display_name, name_search, credit_limit_minor, created_by, last_activity_at)
    select ${shopId}, c.id, 'Client ' || lpad(n::text, 5, '0'), 'client ' || lpad(n::text, 5, '0'), null, ${userId}, now()
    from (select id, row_number() over (order by phone) n from customers where phone like '+21266%') c`);
  await db.execute(sql`
    insert into ledger_transactions
      (shop_id, account_id, account_seq, type, amount_minor, effect_minor, balance_after_minor, reference, payment_method,
       source, client_operation_id, created_by, occurred_at, posted_at, created_at)
    select ${shopId}, a.id, s,
      (case when s % 2 = 1 then 'credit' else 'payment' end)::tx_type,
      case when s % 2 = 1 then 300 else 100 end,
      case when s % 2 = 1 then 300 else -100 end,
      300 * ((s + 1) / 2) - 100 * (s / 2),
      (case when s % 2 = 1 then 'K-' else 'P-' end) || upper(substr(md5(a.id::text || ':' || s), 1, 16)),
      (case when s % 2 = 0 then 'cash' end)::payment_method,
      'merchant_app', md5(a.id::text || ':op:' || s), ${userId}, t.ts, t.ts, t.ts
    from (select id, row_number() over (order by id) rn from customer_accounts where shop_id = ${shopId}) a
    cross join generate_series(1, ${perAccount}) s
    cross join lateral (select now() - ((a.rn * ${perAccount} + (${perAccount} - s)) * interval '7 seconds') ts) t`);
  await db.execute(sql`
    update customer_accounts set balance_minor = 300 * ((${perAccount} + 1) / 2) - 100 * (${perAccount} / 2)
    where shop_id = ${shopId}`);
  await db.execute(sql.raw("alter table ledger_transactions enable trigger user"));
  await db.execute(sql.raw("alter table customer_accounts enable trigger user"));
  await db.execute(sql.raw("analyze"));
  return perAccount;
}

async function time<T>(fn: () => Promise<T>, runs = 7): Promise<{ medianMs: number; p95Ms: number; maxMs: number }> {
  await fn(); // warm-up
  const ms: number[] = [];
  for (let i = 0; i < runs; i++) {
    const s = performance.now();
    await fn();
    ms.push(performance.now() - s);
  }
  ms.sort((a, b) => a - b);
  const r = (x: number) => Math.round(x * 10) / 10;
  return { medianMs: r(ms[Math.floor(ms.length / 2)]!), p95Ms: r(ms[Math.min(ms.length - 1, Math.ceil(ms.length * 0.95) - 1)]!), maxMs: r(ms[ms.length - 1]!) };
}

run("scale (PERF=1)", () => {
  const results: Record<string, unknown>[] = [];

  for (const scale of SCALES) {
    it(`${scale.customers} customers / ${scale.transactions} transactions`, async () => {
      const db = await freshDb();
      const { ctx } = await merchantWithShop(db, "Perf", null);
      const loadStart = performance.now();
      const perAccount = await load(db, ctx.shop.id, ctx.userId, scale.customers, scale.transactions);
      const loadMs = Math.round(performance.now() - loadStart);
      const [{ n: txCount }] = rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int n from ledger_transactions`));
      expect(txCount).toBe(scale.customers * perAccount);

      const accounts = await db.select().from(customerAccounts).where(eq(customerAccounts.shopId, ctx.shop.id));
      // Integrity before measuring: every account reconciles (cache = ledger sum = chain end).
      const admin = await actorFor(db);
      await grantAdmin(db, admin.userId);
      const reconStart = performance.now();
      const recon = await runReconciliation(db, { ...admin, adminRole: "platform_owner" as const }, { shopId: ctx.shop.id });
      const reconMs = Math.round(performance.now() - reconStart);
      expect(recon.mismatches).toHaveLength(0);

      const mid = accounts[Math.floor(accounts.length / 2)]!;
      const name = mid.displayName;
      const [phoneDigits] = rowsOf<{ phone: string }>(await db.execute(sql`select phone from customers c join customer_accounts a on a.customer_id = c.id where a.id = ${mid.id}`));

      // Cursor walk: 5 pages deep in the customer list and shop history.
      const deepCustomers = async () => {
        let cursor: string | undefined;
        for (let i = 0; i < 5; i++) cursor = (await searchAccounts(db, ctx, { cursor, limit: 20 })).nextCursor ?? undefined;
      };
      const deepHistory = async () => {
        let before: { at: string; id: string } | undefined;
        for (let i = 0; i < 5; i++) before = (await listShopLedger(db, ctx.shop.id, { before, limit: 20 })).next ?? undefined;
      };
      const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Casablanca" }).format(new Date());
      const phone = await actorFor(db, phoneDigits.phone);

      const m = {
        customerSearchByName: await time(() => searchAccounts(db, ctx, { q: name.toLowerCase() })),
        customerSearchByNamePrefix: await time(() => searchAccounts(db, ctx, { q: "client 00" })),
        customerSearchByPhone: await time(() => searchAccounts(db, ctx, { q: phoneDigits.phone.slice(-6) })),
        customerListFirstPage: await time(() => searchAccounts(db, ctx, {})),
        customerList5PagesDeep: await time(deepCustomers),
        customerProfile: await time(async () => {
          await getAccount(db, ctx, mid.id);
          await listAccountLedger(db, { shopId: ctx.shop.id, accountId: mid.id }, { limit: 3 });
        }),
        accountHistoryFirstPage: await time(() => listAccountLedger(db, { shopId: ctx.shop.id, accountId: mid.id })),
        shopHistoryFirstPage: await time(() => listShopLedger(db, ctx.shop.id, {})),
        shopHistoryFilteredToday: await time(() => listShopLedger(db, ctx.shop.id, { filter: "payments", from: today, to: today })),
        shopHistory5PagesDeep: await time(deepHistory),
        dashboard: await time(() => getMerchantDashboard(db, ctx)),
        qrIssueAndResolve: await time(async () => {
          const qr = await issueCustomerQr(db, phone, mid.id);
          await resolveCustomerQr(db, ctx, qr.payload);
        }, 5),
        postCredit: await time(() => postCredit(db, ctx, mid.id, { amountMinor: 100, operationId: op(), overrideLimit: false, notify: false })),
        recordPayment: await time(() => recordPayment(db, ctx, mid.id, { amountMinor: 100, method: "cash", operationId: op(), notify: false })),
      };
      expect((await checkAccount(db, (await db.select().from(customerAccounts).where(eq(customerAccounts.id, mid.id)))[0]!)).result).toBe("match");
      results.push({ ...scale, perAccount, loadMs, reconciliationMs: reconMs, accountsReconciled: recon.accountsChecked, timings: m });
      process.stderr.write(`\n${JSON.stringify(results[results.length - 1])}\n`);
    }, 900_000);
  }

  it("writes the results", () => {
    mkdirSync("docs/perf", { recursive: true });
    writeFileSync(
      "docs/perf/phase4-scale.json",
      JSON.stringify({ measuredAt: new Date().toISOString(), engine: "PGlite (in-process WASM PostgreSQL 17)", node: process.version, results }, null, 2),
    );
    expect(results.length).toBe(SCALES.length);
  });
});
