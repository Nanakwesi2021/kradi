import { describe, expect, it } from "vitest";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { sql } from "drizzle-orm";
import * as schema from "@/server/db/schema";
import type { Db } from "@/server/db/client";
import { loadMerchantContext } from "@/server/auth/context";
import { checkAccount } from "@/server/domain/reconciliation";
import { getAccount } from "@/server/domain/customers";
import { postCredit } from "@/server/domain/ledger";

/**
 * Existing-merchant migration (Phase 13 §84–§85). A database is migrated to
 * the Phase 12 schema only (journal cut before 0013), filled with
 * pre-Phase-13 data, fingerprinted, then migrated with the real migrations
 * folder (only 0013 runs) and fingerprinted again. Fixture rows are written
 * in SQL with the ledger triggers disabled for the load only (same method as
 * tests/perf), chain-valid, then reconciled after the migration.
 */
const rows = <T,>(r: unknown) => (r as { rows: T[] }).rows;

async function prePhase13Db() {
  const dir = mkdtempSync(join(tmpdir(), "kredi-mig-"));
  cpSync("drizzle", dir, { recursive: true });
  const journalPath = join(dir, "meta/_journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8")) as { entries: { tag: string; idx: number }[] };
  // Phase 12 schema: everything before 0013 (later migrations must not be pre-applied either,
  // or the migrator — which compares timestamps — would skip 0013).
  journal.entries = journal.entries.filter((e) => e.idx < 13);
  writeFileSync(journalPath, JSON.stringify(journal));
  const client = new PGlite();
  const db = drizzle(client, { schema }) as unknown as Db;
  await migrate(drizzle(client), { migrationsFolder: dir });
  return { client, db };
}

async function load(db: Db) {
  await db.execute(sql.raw("alter table ledger_transactions disable trigger user"));
  await db.execute(sql.raw("alter table customer_accounts disable trigger user"));
  // Two pre-existing merchants, each with one shop, an owner, a staff member, customers and history.
  for (const m of [1, 2]) {
    const [owner] = rows<{ id: string }>(await db.execute(sql`insert into users (phone, name) values (${`+21266100000${m}`}, ${`Owner ${m}`}) returning id`));
    const [staff] = rows<{ id: string }>(await db.execute(sql`insert into users (phone, name) values (${`+21266200000${m}`}, ${`Staff ${m}`}) returning id`));
    const [merchant] = rows<{ id: string }>(await db.execute(sql`insert into merchants (owner_user_id, business_name) values (${owner!.id}, ${`Hanout ${m}`}) returning id`));
    const [shop] = rows<{ id: string }>(await db.execute(sql`insert into shops (merchant_id, name) values (${merchant!.id}, ${`Hanout ${m}`}) returning id`));
    await db.execute(sql`insert into staff_members (shop_id, user_id, role, display_name) values (${shop!.id}, ${owner!.id}, 'owner', 'Owner'), (${shop!.id}, ${staff!.id}, 'staff', 'Staff')`);
    await db.execute(sql`insert into sessions (user_id, token_hash, expires_at) values (${owner!.id}, ${`hash-${m}`}, now() + interval '1 day')`);
    await db.execute(sql`insert into subscription_plans (id, name) values ('starter', 'Starter') on conflict do nothing`);
    await db.execute(sql`insert into merchant_subscriptions (merchant_id, plan_id, status) values (${merchant!.id}, 'starter', 'active')`);
    for (let c = 0; c < 5; c++) {
      const [cust] = rows<{ id: string }>(await db.execute(sql`insert into customers (phone) values (${`+2126630${m}${c}000`}) returning id`));
      const [acc] = rows<{ id: string }>(await db.execute(sql`insert into customer_accounts (shop_id, customer_id, display_name, created_by, balance_minor) values (${shop!.id}, ${cust!.id}, ${`Client ${m}-${c}`}, ${owner!.id}, 0) returning id`));
      // credit 300, payment 100, credit 300 → balance 500 (chain-valid)
      const steps = [
        { type: "credit", amt: 300, eff: 300, bal: 300 },
        { type: "payment", amt: 100, eff: -100, bal: 200 },
        { type: "credit", amt: 300, eff: 300, bal: 500 },
      ];
      for (const [i, s] of steps.entries()) {
        await db.execute(sql`insert into ledger_transactions (shop_id, account_id, account_seq, type, amount_minor, effect_minor, balance_after_minor, reference, payment_method, source, client_operation_id, created_by)
          values (${shop!.id}, ${acc!.id}, ${i + 1}, ${s.type}::tx_type, ${s.amt}, ${s.eff}, ${s.bal}, ${`K-MIG${m}${c}${i}XYZ`}, ${s.type === "payment" ? "cash" : null}::payment_method, 'merchant_app', ${`mig-${m}-${c}-${i}`}, ${owner!.id})`);
      }
      await db.execute(sql`update customer_accounts set balance_minor = 500 where id = ${acc!.id}`);
      await db.execute(sql`insert into notifications (shop_id, recipient_phone, template, payload, account_id, status) values (${shop!.id}, '+212600000000', 'reminder', '{}'::jsonb, ${acc!.id}, 'sent')`);
    }
    await db.execute(sql`insert into audit_logs (shop_id, actor_user_id, action, entity_type) values (${shop!.id}, ${owner!.id}, 'shop.created', 'shop')`);
  }
  await db.execute(sql.raw("alter table ledger_transactions enable trigger user"));
  await db.execute(sql.raw("alter table customer_accounts enable trigger user"));
}

async function fingerprint(db: Db) {
  const q = async (s: string) => rows<Record<string, unknown>>(await db.execute(sql.raw(s)));
  return {
    merchants: await q("select id, owner_user_id, business_name, status from merchants order by id"),
    shops: await q("select id, merchant_id, name, status from shops order by id"),
    staff: await q("select id, shop_id, user_id, role, status from staff_members order by id"),
    customers: await q("select id, phone from customers order by id"),
    accounts: await q("select id, shop_id, customer_id, balance_minor from customer_accounts order by id"),
    ledger: await q("select id, shop_id, account_id, account_seq, type, amount_minor, effect_minor, balance_after_minor, reference from ledger_transactions order by id"),
    totals: await q(`select (select count(*) from ledger_transactions)::int tx, (select sum(amount_minor) filter (where type='credit') from ledger_transactions)::text credit,
      (select sum(amount_minor) filter (where type='payment') from ledger_transactions)::text paid, (select sum(balance_minor) from customer_accounts)::text outstanding,
      (select count(*) from audit_logs)::int audit, (select count(*) from notifications)::int notifications, (select count(*) from customers)::int customers`),
    subscriptions: await q("select id, merchant_id, plan_id, status from merchant_subscriptions order by id"),
    sessions: await q("select id, user_id, revoked_at from sessions order by id"),
  };
}

describe("existing merchant migration to organizations (§84–§85)", () => {
  it("0013 preserves every id, row and total; adds exactly one org_owner per merchant; merchants keep working", async () => {
    const { client, db } = await prePhase13Db();
    await load(db);
    const before = await fingerprint(db);
    expect(before.totals[0]).toMatchObject({ tx: 30, credit: "6000", paid: "1000", outstanding: "5000", audit: 2, notifications: 10, customers: 10 });
    // Apply the real migrations folder: only 0013 is pending.
    await migrate(drizzle(client), { migrationsFolder: "drizzle" });
    const after = await fingerprint(db);
    expect(after).toEqual(before);
    const members = rows<{ merchant_id: string; user_id: string; role: string; status: string }>(await db.execute(sql`select merchant_id, user_id, role, status from organization_members order by merchant_id`));
    expect(members).toEqual(
      (before.merchants as { id: string; owner_user_id: string }[]).map((m) => ({ merchant_id: m.id, user_id: m.owner_user_id, role: "org_owner", status: "active" })).sort((a, b) => a.merchant_id.localeCompare(b.merchant_id)),
    );
    const [cols] = rows<{ country: string; currency: string }>(await db.execute(sql`select country, currency from merchants limit 1`));
    expect(cols).toEqual({ country: "MA", currency: "MAD" });
    // Every account reconciles against its ledger chain after the migration.
    for (const a of before.accounts as { id: string; shop_id: string; balance_minor: number }[]) {
      expect((await checkAccount(db, { id: a.id, shopId: a.shop_id, balanceMinor: Number(a.balance_minor) })).result).toBe("match");
    }
    // An existing owner and staff member work exactly as before (no active shop chosen → their membership).
    const m0 = before.merchants[0] as { owner_user_id: string };
    const ctx = (await loadMerchantContext(db, { userId: m0.owner_user_id, phone: "", name: null, locale: "fr", adminRole: null, sessionId: "00000000-0000-0000-0000-000000000000", requestId: "r" }))!;
    expect(ctx.role).toBe("owner");
    const acc = (before.accounts as { id: string; shop_id: string }[]).find((a) => a.shop_id === ctx.shop.id)!;
    expect((await getAccount(db, ctx, acc.id)).balanceMinor).toBe(500);
    const posted = await postCredit(db, ctx, acc.id, { amountMinor: 100, operationId: "11111111-1111-4111-8111-111111111111", overrideLimit: false, notify: false });
    expect(posted.transaction.balanceAfterMinor).toBe(600);
    // Re-running the migrator is a no-op.
    await migrate(drizzle(client), { migrationsFolder: "drizzle" });
    expect(rows<{ n: number }>(await db.execute(sql`select count(*)::int n from organization_members`))[0]!.n).toBe(2);
    await client.close();
  });
});
