import { describe, expect, it } from "vitest";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { sql } from "drizzle-orm";

/**
 * Network migration safety (Phase 19 §73–§74). A database at the Phase 17
 * schema (journal cut before 0017) holds customers at two shops, ledger rows,
 * and — although no code ever wrote them — a legacy partner app and a
 * merchant-level installation (to prove 0018's index change is safe even then).
 * After 0017 + 0018: same people, same accounts, same ledger, no duplicate
 * customers, every shop `is_sandbox = false`, no network rows invented.
 */
const rows = <T,>(r: unknown) => (r as { rows: T[] }).rows;

describe("0017 + 0018 on existing data", () => {
  it("changes no identity, relationship or financial row and creates no network relationship by itself", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kredi-mig19-"));
    cpSync("drizzle", dir, { recursive: true });
    const jp = join(dir, "meta/_journal.json");
    const j = JSON.parse(readFileSync(jp, "utf8")) as { entries: { idx: number }[] };
    j.entries = j.entries.filter((e) => e.idx < 17);
    writeFileSync(jp, JSON.stringify(j));
    const client = new PGlite();
    const db = drizzle(client);
    await migrate(db, { migrationsFolder: dir });

    const one = async <T,>(q: ReturnType<typeof sql>) => rows<T>(await db.execute(q))[0]!;
    const owner = await one<{ id: string }>(sql`insert into users (phone, name) values ('+212661000101', 'Owner') returning id`);
    const m = await one<{ id: string }>(sql`insert into merchants (owner_user_id, business_name) values (${owner.id}, 'Org') returning id`);
    const s1 = await one<{ id: string }>(sql`insert into shops (merchant_id, name) values (${m.id}, 'One') returning id`);
    const s2 = await one<{ id: string }>(sql`insert into shops (merchant_id, name) values (${m.id}, 'Two') returning id`);
    const c = await one<{ id: string }>(sql`insert into customers (phone) values ('+212661000102') returning id`);
    for (const [i, s] of [s1, s2].entries()) {
      const a = await one<{ id: string }>(sql`insert into customer_accounts (shop_id, customer_id, display_name, name_search, created_by) values (${s.id}, ${c.id}, 'Same Person', 'same person', ${owner.id}) returning id`);
      await db.execute(sql`insert into ledger_transactions (shop_id, account_id, account_seq, type, amount_minor, effect_minor, balance_after_minor, reference, source, client_operation_id, created_by)
        values (${s.id}, ${a.id}, 1, 'credit', ${1000 * (i + 1)}, ${1000 * (i + 1)}, ${1000 * (i + 1)}, ${`K-MIG19${i}`}, 'merchant_app', ${`00000000-0000-4000-8000-00000000019${i}`}, ${owner.id})`);
      await db.execute(sql`update customer_accounts set balance_minor = ${1000 * (i + 1)} where id = ${a.id}`);
    }
    const app = await one<{ id: string }>(sql`insert into partner_apps (name, client_id, client_secret_hash, created_by) values ('Legacy', 'legacy', 'x', ${owner.id}) returning id`);
    await db.execute(sql`insert into merchant_partner_installations (merchant_id, partner_app_id, installed_by) values (${m.id}, ${app.id}, ${owner.id})`);

    const fp = async () => ({
      people: rows(await db.execute(sql`select id, phone from customers order by id`)),
      accounts: rows(await db.execute(sql`select id, shop_id, customer_id, display_name, balance_minor from customer_accounts order by id`)),
      ledger: rows(await db.execute(sql`select id, account_id, account_seq, type, amount_minor, balance_after_minor, reference from ledger_transactions order by id`)),
      installs: rows(await db.execute(sql`select id, merchant_id, partner_app_id, status from merchant_partner_installations order by id`)),
    });
    const before = await fp();
    const t0 = performance.now();
    await migrate(db, { migrationsFolder: "drizzle" });
    const ms = Math.round(performance.now() - t0);
    expect(await fp()).toEqual(before);
    expect(rows<{ n: number }>(await db.execute(sql`select count(*)::int n from shops where is_sandbox`))[0]!.n).toBe(0);
    for (const t of ["network_connections", "network_consents", "network_memberships", "shop_public_profiles", "network_invitations", "network_access_log"]) {
      expect(rows<{ n: number }>(await db.execute(sql.raw(`select count(*)::int n from ${t}`)))[0]!.n, t).toBe(0);
    }
    // The legacy partner did not become usable: it is an application, not an active partner.
    expect(rows<{ s: string; e: string }>(await db.execute(sql`select lifecycle_status s, environment e from partner_apps`))[0]).toEqual({ s: "applied", e: "sandbox" });
    process.stdout.write(`[mig19] applied 0017+0018 in ${ms} ms; identity, accounts and ledger identical; no network rows created\n`);
  });
});
