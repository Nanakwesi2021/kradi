import { mkdirSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import { recordPayment } from "@/server/domain/ledger";
import { dailySummary, merchantInsights } from "@/server/intelligence/insights";
import { askAssistant } from "@/server/intelligence/ai/assistant";
import { runAnomalyDetection } from "@/server/intelligence/anomalies";
import { assessChurn } from "@/server/intelligence/churn";
import { runAutomatedReminders } from "@/server/intelligence/reminders";
import { checkAccount } from "@/server/domain/reconciliation";
import { freshDb, merchantWithShop, op } from "../helpers";
import { flag, policy } from "./world";

/**
 * Phase 12 §61 measurements. Run with PERF=1 (skipped otherwise):
 *   PERF=1 npx vitest run tests/phase12/perf.test.ts
 * One shop, 1 000 customers, 10 000 ledger rows bulk-loaded chain-valid (the
 * same method as tests/perf/scale.test.ts), then reconciled. PGlite in
 * process on a laptop: relative numbers, not production SLOs. No model
 * provider is called (none configured): AI latency here is the deterministic
 * path, which is what runs today.
 */
const run = process.env.PERF === "1" ? describe : describe.skip;

async function load(db: Db, shopId: string, userId: string, customers: number, perAccount: number) {
  await db.execute(sql.raw("alter table ledger_transactions disable trigger user"));
  await db.execute(sql.raw("alter table customer_accounts disable trigger user"));
  await db.execute(sql`insert into customers (phone) select '+2126' || lpad((70000000 + g)::text, 8, '0') from generate_series(1, ${customers}) g`);
  await db.execute(sql`
    insert into customer_accounts (shop_id, customer_id, display_name, name_search, created_by, created_at, last_activity_at)
    select ${shopId}, c.id, 'Client ' || lpad(n::text, 5, '0'), 'client ' || lpad(n::text, 5, '0'), ${userId}, now() - interval '30 days', now()
    from (select id, row_number() over (order by phone) n from customers where phone like '+21267%') c`);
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
    cross join lateral (select now() - ((a.rn * ${perAccount} + (${perAccount} - s)) * interval '20 seconds') ts) t`);
  await db.execute(sql`update customer_accounts set balance_minor = 300 * ((${perAccount} + 1) / 2) - 100 * (${perAccount} / 2) where shop_id = ${shopId}`);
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

run("Phase 12 intelligence performance (PERF=1)", () => {
  it("1 000 customers / 10 000 transactions", { timeout: 900_000 }, async () => {
    const db = await freshDb();
    const { ctx } = await merchantWithShop(db, "Perf", null);
    await load(db, ctx.shop.id, ctx.userId, 1_000, 10);
    const accounts = ((await db.execute(sql`select id, shop_id as "shopId", balance_minor as "balanceMinor" from customer_accounts where shop_id = ${ctx.shop.id} order by id`)) as unknown as { rows: { id: string; shopId: string; balanceMinor: number }[] }).rows;
    for (const a of accounts.slice(0, 50)) expect((await checkAccount(db, { ...a, balanceMinor: Number(a.balanceMinor) })).result).toBe("match");

    // Critical path without any Phase 12 capability active.
    let i = 0;
    const paymentBefore = await time(() => recordPayment(db, ctx, accounts[i++]!.id, { amountMinor: 1, method: "cash", operationId: op(), notify: false }), 15);

    await flag(db, "merchant_assistant", true, ctx.shop.id);
    await flag(db, "automated_reminders", true);
    await policy(db, ctx.shop.id, ctx.userId, { automationEnabled: true });

    const results = {
      dataset: { customers: 1_000, ledgerRows: 10_000 },
      insights: await time(() => merchantInsights(db, ctx)),
      dailySummary: await time(() => dailySummary(db, ctx)),
      assistantCollectedToday: await time(() => askAssistant(db, ctx, "How much did I collect today?")),
      assistantOutstanding: await time(() => askAssistant(db, ctx, "Which customers owe me money?")),
      assistantProposal: await time(() => askAssistant(db, ctx, "Record a 1 MAD payment from Client 00001")),
      anomalyDetectionRun: await time(() => runAnomalyDetection(db), 3),
      churnAllShops: await time(() => assessChurn(db), 3),
      automatedRemindersRun: await time(() => runAutomatedReminders(db), 1),
      paymentBefore,
      paymentWithAiActive: await time(() => recordPayment(db, ctx, accounts[i++]!.id, { amountMinor: 1, method: "cash", operationId: op(), notify: false }), 15),
      aiCostPerRequestMicros: 0,
      note: "No model provider configured: every assistant answer used the deterministic path (cost 0). Model latency/cost NOT MEASURED.",
    };
    // The AI layer must not slow money operations: same code path, so within noise.
    expect(results.paymentWithAiActive.medianMs).toBeLessThan(Math.max(results.paymentBefore.medianMs * 2, results.paymentBefore.medianMs + 50));
    mkdirSync("docs/perf", { recursive: true });
    writeFileSync("docs/perf/phase12-intelligence.json", `${JSON.stringify({ measuredAt: new Date().toISOString(), engine: "PGlite (in-process)", ...results }, null, 2)}\n`);
    process.stdout.write(`[perf12] ${JSON.stringify(results)}\n`);
  });
});
