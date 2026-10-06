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
import { checkAccount } from "@/server/domain/reconciliation";

/**
 * Financial migration invariants (Phase 17 §57–§58). A database at the
 * Phase 16 schema (journal cut before 0016) is filled with pre-Phase-17
 * financial data — credits, payments, reversals, a digital payment with a
 * completed refund, one refund still pending at the provider, subscriptions —
 * fingerprinted, migrated with the real folder (only 0016 runs) and
 * fingerprinted again. Every count and total must be identical; the only
 * intended change is the refund status renaming (pending → processing,
 * succeeded → completed), reported here.
 */
const rows = <T,>(r: unknown) => (r as { rows: T[] }).rows;

async function prePhase17Db() {
  const dir = mkdtempSync(join(tmpdir(), "kredi-mig17-"));
  cpSync("drizzle", dir, { recursive: true });
  const journalPath = join(dir, "meta/_journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8")) as { entries: { idx: number }[] };
  journal.entries = journal.entries.filter((e) => e.idx < 16);
  writeFileSync(journalPath, JSON.stringify(journal));
  const client = new PGlite();
  await migrate(drizzle(client), { migrationsFolder: dir });
  return { client, db: drizzle(client, { schema }) as unknown as Db };
}

async function load(db: Db) {
  const one = async <T,>(q: ReturnType<typeof sql>) => rows<T>(await db.execute(q))[0]!;
  const owner = await one<{ id: string }>(sql`insert into users (phone, name) values ('+212661000001', 'Owner') returning id`);
  const cust = await one<{ id: string }>(sql`insert into users (phone, name) values ('+212661000002', 'Client') returning id`);
  const m = await one<{ id: string }>(sql`insert into merchants (owner_user_id, business_name) values (${owner.id}, 'Hanout') returning id`);
  const s = await one<{ id: string }>(sql`insert into shops (merchant_id, name) values (${m.id}, 'Hanout') returning id`);
  await db.execute(sql`insert into staff_members (shop_id, user_id, role, display_name) values (${s.id}, ${owner.id}, 'owner', 'Owner')`);
  await db.execute(sql`insert into subscription_plans (id, name, price_monthly_minor) values ('starter', 'Starter', 9900) on conflict do nothing`);
  await db.execute(sql`insert into merchant_subscriptions (merchant_id, plan_id, status) values (${m.id}, 'starter', 'active')`);
  const c = await one<{ id: string }>(sql`insert into customers (phone) values ('+212661000002') returning id`);
  const a = await one<{ id: string }>(sql`insert into customer_accounts (shop_id, customer_id, display_name, name_search, created_by) values (${s.id}, ${c.id}, 'Client', 'client', ${owner.id}) returning id`);
  // Ledger through the triggers (no bypass): credit 1000, payment 300 (digital), credit 200, reversal of it.
  const post = async (seq: number, type: string, amount: number, effect: number, after: number, ref: string, opId: string, extra = sql``) =>
    one<{ id: string }>(sql`insert into ledger_transactions (shop_id, account_id, account_seq, type, amount_minor, effect_minor, balance_after_minor, reference, source, client_operation_id, created_by, payment_method ${extra.queryChunks.length ? sql`, reverses_transaction_id, reason` : sql``})
      values (${s.id}, ${a.id}, ${seq}, ${type}::tx_type, ${amount}, ${effect}, ${after}, ${ref}, ${type === "payment" ? "payment_provider" : "merchant_app"}, ${opId}, ${owner.id}, ${type === "payment" ? sql`'card'::payment_method` : sql`null`} ${extra}) returning id`);
  await post(1, "credit", 1000, 1000, 1000, "K-MIG00001", "00000000-0000-4000-8000-000000000001");
  const payId = "00000000-0000-4000-8000-0000000000aa";
  const ptx = await post(2, "payment", 300, -300, 700, "P-MIG00002", payId);
  const c2 = await post(3, "credit", 200, 200, 900, "K-MIG00003", "00000000-0000-4000-8000-000000000003");
  await post(4, "reversal", 200, -200, 700, "R-MIG00004", "00000000-0000-4000-8000-000000000004", sql`, ${c2.id}, 'duplicate'`);
  await db.execute(sql`update customer_accounts set balance_minor = 700 where id = ${a.id}`);
  // A digital payment (refund completed) and a second one with a refund pending at the provider.
  await db.execute(sql`insert into payments (id, shop_id, account_id, amount_minor, status, provider, provider_reference, idempotency_key, initiated_by, ledger_transaction_id, ledger_status, expires_at, refunded_minor)
    values (${payId}, ${s.id}, ${a.id}, 300, 'refunded', 'sandbox', 'SBX_OLD1', 'idem-1', ${cust.id}, ${ptx.id}, 'posted', now(), 300),
           ('00000000-0000-4000-8000-0000000000bb', ${s.id}, ${a.id}, 100, 'succeeded', 'sandbox', 'SBX_OLD2', 'idem-2', ${cust.id}, null, 'needs_review', now(), 0)`);
  await db.execute(sql`insert into payment_refunds (payment_id, amount_minor, status, requested_by) values (${payId}, 300, 'succeeded', ${owner.id}), ('00000000-0000-4000-8000-0000000000bb', 100, 'pending', ${owner.id})`);
  return { accountId: a.id, shopId: s.id };
}

async function fingerprint(db: Db) {
  const q = async (s: string) => rows<Record<string, unknown>>(await db.execute(sql.raw(s)));
  return {
    totals: (
      await q(`select (select count(*) from customers)::int customers, (select count(*) from merchants)::int merchants, (select count(*) from shops)::int shops,
      (select count(*) from ledger_transactions)::int tx, (select coalesce(sum(amount_minor),0) from ledger_transactions where type='credit')::text credit_total,
      (select coalesce(sum(amount_minor),0) from ledger_transactions where type='payment')::text payment_total,
      (select coalesce(sum(effect_minor),0) from ledger_transactions where type='reversal')::text reversal_total,
      (select coalesce(sum(balance_minor),0) from customer_accounts)::text outstanding,
      (select count(*) from payments)::int payments, (select coalesce(sum(amount_minor),0) from payments)::text payments_total,
      (select count(*) from payment_refunds)::int refunds, (select coalesce(sum(amount_minor),0) from payment_refunds)::text refunds_total,
      (select count(*) from merchant_subscriptions)::int subscriptions, (select coalesce(sum(p.price_monthly_minor),0) from merchant_subscriptions s join subscription_plans p on p.id = s.plan_id)::text billing_total`)
    )[0],
    ledger: await q("select id, account_id, account_seq, type, amount_minor, effect_minor, balance_after_minor, reference from ledger_transactions order by id"),
    payments: await q("select id, status, amount_minor, ledger_transaction_id, ledger_status, refunded_minor from payments order by id"),
    refundIds: await q("select id, payment_id, amount_minor from payment_refunds order by id"),
  };
}

describe("Phase 17 migration on existing financial data (§57–§58)", () => {
  it("0016 changes no count or total; refunds are renamed (pending → processing, succeeded → completed); ledger and payments untouched", async () => {
    const { client, db } = await prePhase17Db();
    const { accountId, shopId } = await load(db);
    const before = await fingerprint(db);
    expect(before.totals).toMatchObject({ customers: 1, merchants: 1, shops: 1, tx: 4, credit_total: "1200", payment_total: "300", reversal_total: "-200", outstanding: "700", payments: 2, refunds: 2, subscriptions: 1, billing_total: "9900" });
    const statusBefore = rows<{ status: string }>(await db.execute(sql`select status from payment_refunds order by status`)).map((r) => r.status);
    expect(statusBefore).toEqual(["pending", "succeeded"]);

    const t0 = performance.now();
    await migrate(drizzle(client), { migrationsFolder: "drizzle" });
    const ms = Math.round(performance.now() - t0);

    const after = await fingerprint(db);
    expect(after).toEqual(before);
    const statusAfter = rows<{ status: string }>(await db.execute(sql`select status from payment_refunds order by status`)).map((r) => r.status);
    expect(statusAfter).toEqual(["completed", "processing"]);
    expect((await checkAccount(db, { id: accountId, shopId, balanceMinor: 700 })).result).toBe("match");
    // New tables exist and are empty; the journal has no invented history.
    const empty = rows<{ n: number }>(await db.execute(sql`select (select count(*) from journal_entries) + (select count(*) from settlement_batches) + (select count(*) from reconciliation_exceptions) + (select count(*) from fee_schedules) as n`))[0]!;
    expect(Number(empty.n)).toBe(0);
    process.stdout.write(`[mig17] applied 0016 in ${ms} ms; fingerprint identical; refunds renamed ${JSON.stringify({ statusBefore, statusAfter })}\n`);
  });
});
