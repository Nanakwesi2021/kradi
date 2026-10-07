import { eq, sql } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import { users } from "@/server/db/schema";
import { merchantWithShop } from "../helpers";

/**
 * Seeded synthetic world for Phase 18 evaluation (§78: no production data).
 *
 * Generative story, written down so results can be read for what they are:
 * - each customer has a personal mean repayment interval μ ∈ {5, 10, 20, 35}
 *   days and draws intervals from a gamma(shape 4) around μ (moderately regular);
 * - after each repayment the merchant gives new credit within a few days, so
 *   the balance stays positive most of the time;
 * - with probability `stopShare` a customer stops repaying at a random day
 *   (behaviour change: the event a delay estimate should catch);
 * - the owner's language and shop size are assigned independently of all of
 *   the above, so a fair method should show no difference between groups.
 * History is written directly (triggers disabled for the fixture only), with
 * a consistent balance chain, over `days` days ending now.
 */
export function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** Gamma(k, θ) for integer k: sum of k exponentials. */
const gamma = (r: () => number, k: number, theta: number) => {
  let x = 0;
  for (let i = 0; i < k; i++) x += -Math.log(1 - r()) * theta;
  return x;
};

export interface WorldSpec {
  seed: number;
  shops: { name: string; locale: "fr" | "ar" | "en"; customers: number }[];
  days: number;
  stopShare: number;
}

export interface World {
  shops: { shopId: string; userId: string; locale: string; customers: number }[];
  rows: number;
  stopped: number;
}

export async function buildWorld(db: Db, spec: WorldSpec, now = new Date()): Promise<World> {
  const r = rng(spec.seed);
  const DAY = 86_400_000;
  const start = now.getTime() - spec.days * DAY;
  const out: World = { shops: [], rows: 0, stopped: 0 };
  await db.execute(sql.raw("alter table ledger_transactions disable trigger user"));
  await db.execute(sql.raw("alter table customer_accounts disable trigger user"));
  try {
    for (const [si, shop] of spec.shops.entries()) {
      const { ctx, owner } = await merchantWithShop(db, shop.name, null);
      await db.update(users).set({ locale: shop.locale }).where(eq(users.id, owner.userId));
      const shopId = ctx.shop.id;
      const prefix = `+2125${String(40 + si).padStart(2, "0")}`;
      await db.execute(sql`insert into customers (phone) select ${prefix} || lpad(g::text, 6, '0') from generate_series(1, ${shop.customers}) g`);
      await db.execute(sql`
        insert into customer_accounts (shop_id, customer_id, display_name, name_search, created_by, created_at, last_activity_at)
        select ${shopId}, c.id, 'Client ' || ${si} || '-' || lpad(n::text, 4, '0'), 'client ' || ${si} || '-' || lpad(n::text, 4, '0'), ${ctx.userId}, ${new Date(start - DAY).toISOString()}::timestamptz, now()
        from (select id, row_number() over (order by phone) n from customers where phone like ${prefix + "%"}) c`);
      const accounts = ((await db.execute(sql`select id from customer_accounts where shop_id = ${shopId} order by display_name`)) as unknown as { rows: { id: string }[] }).rows;
      const values: string[] = [];
      const balances: [string, number][] = [];
      for (const a of accounts) {
        const mu = [5, 10, 20, 35][Math.floor(r() * 4)]!;
        const stopsAt = r() < spec.stopShare ? start + (0.3 + 0.6 * r()) * spec.days * DAY : Infinity;
        if (stopsAt !== Infinity) out.stopped++;
        let t = start + r() * 3 * DAY;
        let bal = 0;
        let seq = 0;
        const push = (type: "credit" | "payment", amount: number, at: number) => {
          seq++;
          bal += type === "credit" ? amount : -amount;
          const ts = new Date(at).toISOString();
          values.push(
            `('${shopId}','${a.id}',${seq},'${type}',${amount},${type === "credit" ? amount : -amount},${bal},'${type === "credit" ? "K" : "P"}-S${si}${a.id.slice(0, 8).toUpperCase()}${String(seq).padStart(4, "0")}',${type === "payment" ? "'cash'" : "null"},'merchant_app','syn-${a.id}-${seq}','${ctx.userId}','${ts}','${ts}','${ts}')`,
          );
        };
        push("credit", 20_000 + Math.floor(r() * 60_000), t);
        for (;;) {
          t += Math.max(0.5, gamma(r, 4, mu / 4)) * DAY;
          if (t >= now.getTime() || t >= stopsAt) break;
          const pay = Math.max(100, Math.min(bal, Math.floor(bal * (0.5 + 0.5 * r()))));
          if (bal > 0) push("payment", pay, t);
          const ct = t + r() * 3 * DAY;
          if (ct < now.getTime()) push("credit", 10_000 + Math.floor(r() * 50_000), ct);
        }
        balances.push([a.id, bal]);
      }
      for (let i = 0; i < values.length; i += 1000) {
        await db.execute(
          sql.raw(`insert into ledger_transactions (shop_id, account_id, account_seq, type, amount_minor, effect_minor, balance_after_minor, reference, payment_method, source, client_operation_id, created_by, occurred_at, posted_at, created_at) values ${values.slice(i, i + 1000).join(",")}`),
        );
      }
      for (const [id, b] of balances) await db.execute(sql`update customer_accounts set balance_minor = ${b} where id = ${id}`);
      out.rows += values.length;
      out.shops.push({ shopId, userId: ctx.userId, locale: shop.locale, customers: accounts.length });
    }
  } finally {
    await db.execute(sql.raw("alter table ledger_transactions enable trigger user"));
    await db.execute(sql.raw("alter table customer_accounts enable trigger user"));
  }
  return out;
}
