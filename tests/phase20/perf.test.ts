import { mkdirSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { lookupCode, searchProducts } from "@/server/commerce/catalog";
import { inventoryReconciliation, shopLocation, stockList } from "@/server/commerce/inventory";
import { checkout, quoteCart, returnSale } from "@/server/commerce/sales";
import { salesReport } from "@/server/commerce/reports";
import { postCredit } from "@/server/domain/ledger";
import { customerIn, freshDb, op, staffOf } from "../helpers";
import { commerceShop } from "./world";

/**
 * Commerce performance and load on PGlite (Phase 20 §80–§82). MEASURED on one
 * laptop with an in-process, single-threaded database: latencies of each
 * operation and correctness after load; NOT a production capacity claim (the
 * PostgreSQL concurrency run is a separate, unexecuted step). → docs/perf/phase20-commerce.json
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
const rows = <T,>(r: unknown) => (r as { rows: T[] }).rows;
const run = process.env.PERF === "1" ? describe : describe.skip;

run("commerce performance (PGlite, PERF=1)", () => {
  it("10 000 products, 400 sales from 3 cashiers, returns, reports; invariants after load", { timeout: 1_800_000 }, async () => {
    const db = await freshDb();
    const { ctx } = await commerceShop(db, { limit: null });
    const loc = await shopLocation(db, ctx);
    const N = 10_000;
    // Fixture: catalog, prices and opening stock written in bulk (the opening stock goes through
    // inventory_movements, so the trigger maintains stock_levels exactly as in production).
    await db.execute(sql`
      with p as (
        insert into products (merchant_id, sku, barcode, name, name_search, unit, cost_minor, low_stock_milli, created_by)
        select ${ctx.shop.merchantId}, 'SKU-' || g, '611' || lpad(g::text, 10, '0'), 'Produit ' || g, 'produit ' || g, 'piece', 50 + (g % 500), 5000, ${ctx.userId} from generate_series(1, ${N}) g
        returning id, cost_minor)
      , pr as (insert into product_prices (merchant_id, product_id, price_minor, created_by) select ${ctx.shop.merchantId}, id, cost_minor * 2, ${ctx.userId} from p returning product_id)
      insert into inventory_movements (merchant_id, location_id, product_id, type, qty_milli, source_type, operation_id, actor_user_id)
      select ${ctx.shop.merchantId}, ${loc.id}, product_id, 'OPENING_BALANCE', 1000000, 'manual', 'open-' || product_id, ${ctx.userId} from pr`);
    const ids = rows<{ id: string }>(await db.execute(sql`select id from products where merchant_id = ${ctx.shop.merchantId} order by sku limit 50`)).map((r) => r.id);

    const search: number[] = [];
    for (let i = 0; i < 40; i++) await time(() => searchProducts(db, ctx, { text: `produit ${(i * 37) % 999}` }), search);
    const barcode: number[] = [];
    for (let i = 1; i <= 40; i++) await time(() => lookupCode(db, ctx, `611${String(i * 211).padStart(10, "0")}`), barcode);

    const cashiers = [ctx, await staffOf(db, ctx), await staffOf(db, ctx)];
    const customers = await Promise.all(Array.from({ length: 20 }, (_, i) => customerIn(db, ctx, { name: `Client ${i}`, limit: null })));
    const checkoutMs: number[] = [];
    const done: Awaited<ReturnType<typeof checkout>>[] = [];
    for (let i = 0; i < 400; i++) {
      const lines = [0, 1, 2].map((k) => ({ productId: ids[(i + k * 7) % ids.length]!, qtyMilli: 1_000 * (1 + ((i + k) % 3)) }));
      const who = cashiers[i % 3]!;
      // Price the cart the way the POS does (server quote), then choose the tender split.
      const t = (await quoteCart(db, who, { lines })).totalMinor;
      const mode = i % 3;
      const tender = mode === 0 ? { cashMinor: t, creditMinor: 0 } : mode === 1 ? { cashMinor: 0, creditMinor: t } : { cashMinor: Math.floor(t / 3), creditMinor: t - Math.floor(t / 3) };
      done.push(await time(() => checkout(db, who, { operationId: op(), accountId: mode === 0 ? undefined : customers[i % 20]!.id, lines, tender: { ...tender, notify: false } }), checkoutMs));
    }
    // Twenty concurrent checkouts on the same product and customer (PGlite serialises them; correctness, not throughput).
    const concurrent = await Promise.all(Array.from({ length: 20 }, () => checkout(db, ctx, { operationId: op(), accountId: customers[0]!.id, lines: [{ productId: ids[0]!, qtyMilli: 1_000 }], tender: { cashMinor: 0, creditMinor: done[0]!.lines[0]!.unitPriceMinor, notify: false } })));
    expect(new Set(concurrent.map((s) => s.id)).size).toBe(20);

    const returnMs: number[] = [];
    for (const s of done.filter((_, i) => i % 10 === 1).slice(0, 30)) await time(() => returnSale(db, ctx, s.id, { operationId: op(), lines: [{ saleLineId: s.lines[0]!.id, qtyMilli: 1_000 }], reason: "other", restock: true }), returnMs);

    const stockMs: number[] = [];
    for (let i = 0; i < 20; i++) await time(() => stockList(db, ctx, { filter: i % 2 ? "low" : "all", limit: 200 }), stockMs);
    const reportMs: number[] = [];
    for (let i = 0; i < 10; i++) await time(() => salesReport(db, ctx, {}), reportMs);
    const ledgerAlone: number[] = [];
    const acc = await customerIn(db, ctx, { name: "Ledger", limit: null });
    for (let i = 0; i < 30; i++) await time(() => postCredit(db, ctx, acc.id, { amountMinor: 100, operationId: op(), overrideLimit: false, notify: false }), ledgerAlone);
    const ledgerMixed: number[] = [];
    for (let i = 0; i < 30; i++) {
      await salesReport(db, ctx, {});
      await time(() => postCredit(db, ctx, acc.id, { amountMinor: 100, operationId: op(), overrideLimit: false, notify: false }), ledgerMixed);
    }

    // ---- invariants after load (§103–§105)
    const [inv] = rows<Record<string, string>>(
      await db.execute(sql`
        select
          (select count(*) from sales where status <> 'draft' and total_minor <> subtotal_minor - discount_minor) bad_total,
          (select count(*) from sales where status in ('completed','partially_returned','returned') and cash_minor + credit_minor <> total_minor) bad_tender,
          (select count(*) from sales s where status in ('completed','partially_returned','returned') and total_minor <> (select sum(line_total_minor) from sale_lines l where l.sale_id = s.id)) bad_lines,
          (select coalesce(sum(amount_minor), 0) from sale_tenders where method = 'cash') tender_cash,
          (select coalesce(sum(c.amount_minor), 0) from cash_sales c join sale_tenders t on t.cash_sale_id = c.id) cash_rows,
          (select coalesce(sum(amount_minor), 0) from sale_tenders where method = 'credit') tender_credit,
          (select coalesce(sum(l.amount_minor), 0) from ledger_transactions l join sale_tenders t on t.ledger_transaction_id = l.id) credit_rows,
          (select count(*) from (select client_operation_id from ledger_transactions group by shop_id, client_operation_id having count(*) > 1) d) dup_ledger,
          (select count(*) from customer_accounts a where balance_minor <> coalesce((select sum(effect_minor) from ledger_transactions l where l.account_id = a.id), 0)) bad_balance,
          (select coalesce(sum(credit_reduced_minor), 0) from sale_returns) ret_credit,
          (select coalesce(sum(l.amount_minor), 0) - coalesce(sum(r2.amount_minor), 0) from sale_returns r join ledger_transactions l on l.id = r.ledger_reversal_id left join ledger_transactions r2 on r2.id = r.ledger_replacement_id) ret_ledger`),
    );
    const v = Object.fromEntries(Object.entries(inv!).map(([k, x]) => [k, Number(x)]));
    expect(v).toMatchObject({ bad_total: 0, bad_tender: 0, bad_lines: 0, dup_ledger: 0, bad_balance: 0 });
    expect(v.tender_cash).toBe(v.cash_rows);
    expect(v.tender_credit).toBe(v.credit_rows);
    expect(v.ret_credit).toBe(v.ret_ledger);
    expect(await inventoryReconciliation(db, { merchantId: ctx.shop.merchantId })).toEqual([]);

    const out = {
      measuredAt: new Date().toISOString(),
      environment: { database: "PGlite (PostgreSQL 16, in-process WASM, single-threaded)", node: process.version, catalog: N, sales: done.length + concurrent.length, cashiers: 3 },
      productSearchMs: stats(search),
      barcodeLookupMs: stats(barcode),
      checkoutMs: { linesPerSale: 3, mix: "1/3 cash, 1/3 credit, 1/3 mixed", ...stats(checkoutMs) },
      returnMs: stats(returnMs),
      stockList200Ms: stats(stockMs),
      salesReport30dMs: stats(reportMs),
      ledgerCreditMs: { alone: stats(ledgerAlone), interleavedWithSalesReport: stats(ledgerMixed) },
      invariantsAfterLoad: v,
      inventoryReconciliationFindings: 0,
    };
    mkdirSync("docs/perf", { recursive: true });
    writeFileSync("docs/perf/phase20-commerce.json", JSON.stringify(out, null, 2) + "\n");
  });
});
