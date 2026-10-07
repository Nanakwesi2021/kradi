import { describe, expect, it } from "vitest";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { sql } from "drizzle-orm";

/**
 * Commerce migration safety (Phase 20 §86, §106). A database at the Phase 19
 * schema holds customers at two shops, ledger rows, cash sales and an offline
 * sync record. After 0019: same people, accounts, ledger, cash sales and sync
 * history; no commerce row invented; no feature active for anyone.
 */
const rows = <T,>(r: unknown) => (r as { rows: T[] }).rows;

describe("0019 on existing merchant data", () => {
  it("changes no identity, financial or offline row and activates nothing", { timeout: 120_000 }, async () => {
    const dir = mkdtempSync(join(tmpdir(), "kredi-mig20-"));
    cpSync("drizzle", dir, { recursive: true });
    const jp = join(dir, "meta/_journal.json");
    const j = JSON.parse(readFileSync(jp, "utf8")) as { entries: { idx: number }[] };
    j.entries = j.entries.filter((e) => e.idx < 19);
    writeFileSync(jp, JSON.stringify(j));
    const db = drizzle(new PGlite());
    await migrate(db, { migrationsFolder: dir });

    const one = async <T,>(q: ReturnType<typeof sql>) => rows<T>(await db.execute(q))[0]!;
    const owner = await one<{ id: string }>(sql`insert into users (phone, name) values ('+212661000201', 'Owner') returning id`);
    const m = await one<{ id: string }>(sql`insert into merchants (owner_user_id, business_name) values (${owner.id}, 'Org') returning id`);
    const shops = [await one<{ id: string }>(sql`insert into shops (merchant_id, name) values (${m.id}, 'One') returning id`), await one<{ id: string }>(sql`insert into shops (merchant_id, name) values (${m.id}, 'Two') returning id`)];
    const c = await one<{ id: string }>(sql`insert into customers (phone) values ('+212661000202') returning id`);
    for (const [i, s] of shops.entries()) {
      const a = await one<{ id: string }>(sql`insert into customer_accounts (shop_id, customer_id, display_name, name_search, created_by) values (${s.id}, ${c.id}, 'Same Person', 'same person', ${owner.id}) returning id`);
      await db.execute(sql`insert into ledger_transactions (shop_id, account_id, account_seq, type, amount_minor, effect_minor, balance_after_minor, reference, source, client_operation_id, created_by)
        values (${s.id}, ${a.id}, 1, 'credit', ${2000 * (i + 1)}, ${2000 * (i + 1)}, ${2000 * (i + 1)}, ${`K-MIG20${i}`}, 'merchant_app', ${`00000000-0000-4000-8000-00000000020${i}`}, ${owner.id})`);
      await db.execute(sql`update customer_accounts set balance_minor = ${2000 * (i + 1)} where id = ${a.id}`);
      await db.execute(sql`insert into cash_sales (shop_id, amount_minor, client_operation_id, created_by) values (${s.id}, ${700 + i}, ${`cash-${i}`}, ${owner.id})`);
      await db.execute(sql`insert into sync_operations (shop_id, user_id, operation_id, kind, payload_hash, status, protocol_version) values (${s.id}, ${owner.id}, ${`op-${i}`}, 'credit', 'h', 'applied', 2)`);
    }
    const fp = async () => ({
      people: rows(await db.execute(sql`select id, phone from customers order by id`)),
      accounts: rows(await db.execute(sql`select id, shop_id, customer_id, display_name, balance_minor from customer_accounts order by id`)),
      ledger: rows(await db.execute(sql`select id, account_id, account_seq, type, amount_minor, balance_after_minor, reference from ledger_transactions order by id`)),
      cash: rows(await db.execute(sql`select id, shop_id, amount_minor, client_operation_id from cash_sales order by id`)),
      sync: rows(await db.execute(sql`select id, operation_id, kind, status, protocol_version from sync_operations order by id`)),
      shops: rows(await db.execute(sql`select id, merchant_id, name, status from shops order by id`)),
    });
    const before = await fp();
    const t0 = performance.now();
    await migrate(db, { migrationsFolder: "drizzle" });
    const ms = Math.round(performance.now() - t0);
    expect(await fp()).toEqual(before);
    for (const t of ["commerce_activations", "products", "product_prices", "stock_locations", "inventory_movements", "stock_levels", "sales", "sale_tenders", "orders", "suppliers", "purchase_orders", "cash_sessions", "automations", "commerce_tasks", "customer_tags", "customer_notes"]) {
      expect(rows<{ n: number }>(await db.execute(sql.raw(`select count(*)::int n from ${t}`)))[0]!.n, t).toBe(0);
    }
    process.stdout.write(`[mig20] applied 0019 in ${ms} ms; identity, accounts, ledger, cash sales, sync history identical; no commerce row created\n`);
  });
});
