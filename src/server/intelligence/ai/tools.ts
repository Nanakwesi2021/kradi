import "server-only";
import { randomUUID } from "node:crypto";
import { and, desc, eq, gte, gt, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Executor } from "../../db/client";
import { customerAccounts, ledgerTransactions } from "../../db/schema";
import { can, type Permission } from "../../auth/permissions";
import { requireActiveShop, requirePermission, type MerchantContext } from "../../auth/context";
import { searchAccounts } from "../../domain/customers";
import { dailySummary } from "../insights";
import type { AiToolName } from "./catalog";
import type { HowtoTopic, Period } from "./intent";

/**
 * Assistant tools (Phase 12 §40). Each tool declares the staff permission it
 * needs and runs it through `requirePermission` (denials are audited) with
 * the merchant context taken from the session — never from the question.
 * Every query is scoped to `ctx.shop.id`. No tool writes: `propose_payment`
 * returns a proposal; the existing payment endpoint executes it after the
 * merchant confirms, with its own validation, idempotency and audit.
 */
export interface Source {
  type: "transaction" | "account";
  id: string;
  reference?: string;
}
export interface ToolResult {
  /** Translation key of the answer sentence; vars are exact database values. */
  answer: { key: string; vars: Record<string, string | number> };
  items?: { id: string; label: string; minor: number; at?: string; reference?: string }[];
  sources: Source[];
  proposal?: PaymentProposal;
  candidates?: { id: string; name: string; balanceMinor: number }[];
  /** Link to the screen holding the same records (source-backed answers, §49). */
  href?: string;
}
export interface PaymentProposal {
  kind: "record_payment";
  accountId: string;
  accountName: string;
  amountMinor: number;
  balanceMinor: number;
  currency: "MAD";
  /** Fresh idempotency key for the confirmed request: a double tap posts once. */
  operationId: string;
}

type Args = { period?: Period; topic?: HowtoTopic; amountMinor?: number; customer?: string };

interface Tool {
  permission: Permission | null;
  run(db: Executor, ctx: MerchantContext, args: Args): Promise<ToolResult>;
}

const tz = (ctx: MerchantContext) => ctx.shop.timezone;
const startOf = (ctx: MerchantContext, p: Period) => {
  const days = p === "today" ? 0 : p === "week" ? 6 : 29;
  return sql`(date_trunc('day', now() at time zone ${tz(ctx)}) - make_interval(days => ${days})) at time zone ${tz(ctx)}`;
};

/** Same definitions as the dashboard: posted and not reversed (docs/financial-metrics.md). */
async function periodLedger(db: Executor, ctx: MerchantContext, p: Period) {
  const r = alias(ledgerTransactions, "r");
  const notReversed = sql`not exists (select 1 from ${ledgerTransactions} ${r} where ${r.reversesTransactionId} = ${ledgerTransactions.id})`;
  const rows = await db
    .select({ id: ledgerTransactions.id, type: ledgerTransactions.type, amountMinor: ledgerTransactions.amountMinor, reference: ledgerTransactions.reference, createdAt: ledgerTransactions.createdAt })
    .from(ledgerTransactions)
    .where(and(eq(ledgerTransactions.shopId, ctx.shop.id), gte(ledgerTransactions.createdAt, startOf(ctx, p)), sql`${ledgerTransactions.type} in ('credit','payment')`, notReversed))
    .orderBy(desc(ledgerTransactions.createdAt))
    .limit(5_000);
  const sum = (t: string) => rows.filter((x) => x.type === t).reduce((a, x) => a + x.amountMinor, 0);
  return { rows, paidMinor: sum("payment"), paidCount: rows.filter((x) => x.type === "payment").length, creditMinor: sum("credit"), creditCount: rows.filter((x) => x.type === "credit").length };
}

const sourcesOf = (rows: { id: string; reference: string }[]): Source[] =>
  rows.slice(0, 50).map((r) => ({ type: "transaction", id: r.id, reference: r.reference }));

export const TOOLS: Record<AiToolName, Tool> = {
  read_today_totals: {
    permission: "customer.read",
    async run(db, ctx) {
      const l = await periodLedger(db, ctx, "today");
      return {
        answer: { key: "assistant.a.collected_today", vars: { minor: l.paidMinor, n: l.paidCount, creditMinor: l.creditMinor, credits: l.creditCount } },
        sources: sourcesOf(l.rows.filter((r) => r.type === "payment")),
        href: "/m/activity",
      };
    },
  },
  read_period_collected: {
    permission: "reports.read",
    async run(db, ctx, args) {
      const p = args.period ?? "week";
      const l = await periodLedger(db, ctx, p);
      return {
        answer: { key: `assistant.a.period_${p}`, vars: { minor: l.paidMinor, n: l.paidCount, creditMinor: l.creditMinor, credits: l.creditCount } },
        sources: sourcesOf(l.rows),
        href: "/m/more/reports",
      };
    },
  },
  read_outstanding: {
    permission: "customer.read",
    async run(db, ctx): Promise<ToolResult> {
      const [agg] = await db
        .select({ n: sql<number>`count(*)::int`, total: sql<string>`coalesce(sum(${customerAccounts.balanceMinor}), 0)` })
        .from(customerAccounts)
        .where(and(eq(customerAccounts.shopId, ctx.shop.id), gt(customerAccounts.balanceMinor, 0)));
      const top = await searchAccounts(db, ctx, { filter: "owing", limit: 10 });
      const showTotal = can(ctx.role, "totals.read");
      return {
        answer: { key: showTotal ? "assistant.a.outstanding_total" : "assistant.a.outstanding", vars: showTotal ? { n: agg?.n ?? 0, minor: Number(agg?.total ?? 0) } : ({ n: agg?.n ?? 0 } as Record<string, number>) },
        items: top.items.map((a) => ({ id: a.id, label: a.name, minor: a.balanceMinor })),
        sources: top.items.map((a) => ({ type: "account" as const, id: a.id })),
        href: "/m/carnet?filter=owing",
      };
    },
  },
  read_recent_payments: {
    permission: "customer.read",
    async run(db, ctx) {
      const rows = await db
        .select({ id: ledgerTransactions.id, reference: ledgerTransactions.reference, amountMinor: ledgerTransactions.amountMinor, createdAt: ledgerTransactions.createdAt, name: customerAccounts.displayName })
        .from(ledgerTransactions)
        .innerJoin(customerAccounts, eq(customerAccounts.id, ledgerTransactions.accountId))
        .where(and(eq(ledgerTransactions.shopId, ctx.shop.id), eq(ledgerTransactions.type, "payment")))
        .orderBy(desc(ledgerTransactions.createdAt))
        .limit(10);
      return {
        answer: { key: rows.length ? "assistant.a.recent_payments" : "assistant.a.recent_payments_none", vars: { n: rows.length } },
        items: rows.map((r) => ({ id: r.id, label: r.name, minor: r.amountMinor, at: r.createdAt.toISOString(), reference: r.reference })),
        sources: rows.map((r) => ({ type: "transaction" as const, id: r.id, reference: r.reference })),
        href: "/m/activity",
      };
    },
  },
  read_daily_summary: {
    permission: "customer.read",
    async run(db, ctx) {
      const s = await dailySummary(db, ctx);
      return {
        answer: {
          key: "assistant.a.summary",
          vars: { credits: s.creditsRecorded.count, creditMinor: s.creditsRecorded.minor, payments: s.paymentsReceived.count, paidMinor: s.paymentsReceived.minor, owing: s.customersOwing, pending: s.pendingSync },
        },
        sources: [],
        href: "/m",
      };
    },
  },
  explain_feature: {
    permission: null,
    async run(_db, _ctx, args) {
      const topic = args.topic ?? "record_payment";
      const href = { record_payment: "/m/carnet", add_customer: "/m/customers/new", add_credit: "/m/sale", scan_qr: "/m/scan", send_reminder: "/m/carnet?filter=overdue" }[topic];
      return { answer: { key: `assistant.howto.${topic}`, vars: {} }, sources: [], href };
    },
  },
  propose_payment: {
    permission: "payment.record",
    async run(db, ctx, args): Promise<ToolResult> {
      // Same gate the payment service applies: a suspended shop gets no proposal.
      requireActiveShop(ctx, { allowRestricted: true });
      const found = await searchAccounts(db, ctx, { q: args.customer ?? "", limit: 4 });
      const owing = found.items.filter((a) => a.status === "active");
      if (owing.length !== 1) {
        return {
          answer: { key: owing.length ? "assistant.a.which_customer" : "assistant.a.no_customer", vars: { name: args.customer ?? "" } },
          candidates: owing.slice(0, 3).map((a) => ({ id: a.id, name: a.name, balanceMinor: a.balanceMinor })),
          sources: owing.map((a) => ({ type: "account" as const, id: a.id })),
        };
      }
      const a = owing[0]!;
      const amountMinor = args.amountMinor ?? 0;
      return {
        answer: { key: amountMinor > a.balanceMinor ? "assistant.a.confirm_payment_over" : "assistant.a.confirm_payment", vars: amountMinor > a.balanceMinor ? { name: a.name, minor: amountMinor, balanceMinor: a.balanceMinor } : { name: a.name, minor: amountMinor, balanceMinor: a.balanceMinor, afterMinor: a.balanceMinor - amountMinor } },
        proposal: { kind: "record_payment", accountId: a.id, accountName: a.name, amountMinor, balanceMinor: a.balanceMinor, currency: "MAD", operationId: randomUUID() },
        sources: [{ type: "account", id: a.id }],
      };
    },
  },
};

/** Runs a tool with its own authorization. Throws FORBIDDEN (audited) when the role lacks the tool's permission. */
export async function runTool(db: Executor, ctx: MerchantContext, name: AiToolName, args: Args): Promise<ToolResult> {
  const tool = TOOLS[name];
  if (tool.permission) await requirePermission(db, ctx, tool.permission);
  return tool.run(db, ctx, args);
}
