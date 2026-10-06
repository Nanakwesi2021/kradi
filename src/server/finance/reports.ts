import "server-only";
import { sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { AppError } from "../errors";
import type { Actor } from "../auth/context";
import { requireAdminPermission } from "../admin/core";
import { writeAudit } from "../domain/audit";

/**
 * Financial report by domain (Phase 17 §37–§38). Each section names its
 * source table, the statuses it includes, the currency and the scope, so no
 * number can be read as something it is not. Domains are never added
 * together: customer credit is not payment volume, payment volume is not
 * settlement, and none of them is KREDI revenue.
 */
type Row = Record<string, string | number | null>;
const one = async (db: Db, q: ReturnType<typeof sql>) => (((await db.execute(q)) as unknown as { rows: Row[] }).rows[0] ?? {}) as Row;
const many = async (db: Db, q: ReturnType<typeof sql>) => ((await db.execute(q)) as unknown as { rows: Row[] }).rows;
const n = (v: unknown) => Number(v ?? 0);

export async function financialReport(db: Db, actor: Actor, input: { from: Date; to: Date; merchantId?: string }) {
  requireAdminPermission(actor, "finance.view");
  if (!(input.to > input.from) || input.to.getTime() - input.from.getTime() > 366 * 86_400_000) throw new AppError("VALIDATION", { fields: { range: "max_366_days" } });
  const f = input.from.toISOString();
  const t = input.to.toISOString();
  const m = input.merchantId;
  const shopScope = m ? sql`and shop_id in (select id from shops where merchant_id = ${m})` : sql``;

  const credit = await one(
    db,
    sql`select
      count(*) filter (where type = 'credit')::int as credits, coalesce(sum(amount_minor) filter (where type = 'credit'), 0)::text as credit_minor,
      count(*) filter (where type = 'payment')::int as payments, coalesce(sum(amount_minor) filter (where type = 'payment'), 0)::text as payment_minor,
      count(*) filter (where type = 'reversal')::int as reversals, coalesce(sum(effect_minor) filter (where type = 'reversal'), 0)::text as reversal_effect_minor,
      coalesce(sum(effect_minor), 0)::text as net_effect_minor
    from ledger_transactions where created_at >= ${f}::timestamptz and created_at < ${t}::timestamptz ${shopScope}`,
  );
  const outstanding = await one(db, sql`select coalesce(sum(balance_minor), 0)::text as outstanding_minor, count(*) filter (where balance_minor > 0)::int as owing_accounts from customer_accounts where true ${shopScope}`);

  const pay = await one(
    db,
    sql`select
      count(*) filter (where status in ('succeeded','refunded'))::int as verified, coalesce(sum(amount_minor) filter (where status in ('succeeded','refunded')), 0)::text as verified_minor,
      count(*) filter (where status in ('failed','cancelled','expired'))::int as failed,
      count(*) filter (where status in ('initiated','pending','processing'))::int as in_flight,
      count(*) filter (where ledger_status = 'needs_review')::int as needs_review
    from payments where created_at >= ${f}::timestamptz and created_at < ${t}::timestamptz ${shopScope}`,
  );
  const refunds = await one(
    db,
    sql`select count(*) filter (where r.status = 'completed')::int as completed, coalesce(sum(r.amount_minor) filter (where r.status = 'completed'), 0)::text as completed_minor,
      count(*) filter (where r.status in ('requested','approved','processing'))::int as open, count(*) filter (where r.status = 'failed')::int as failed
    from payment_refunds r join payments p on p.id = r.payment_id
    where r.created_at >= ${f}::timestamptz and r.created_at < ${t}::timestamptz ${m ? sql`and p.shop_id in (select id from shops where merchant_id = ${m})` : sql``}`,
  );

  const settlement = await many(
    db,
    sql`select b.provider, b.status, count(distinct b.id)::int as batches, coalesce(sum(i.gross_minor), 0)::text as gross_minor, coalesce(sum(i.fee_minor), 0)::text as fee_minor, coalesce(sum(i.net_minor), 0)::text as net_minor
    from settlement_batches b join settlement_items i on i.batch_id = b.id
    where b.settlement_date >= ${f.slice(0, 10)}::date and b.settlement_date < ${t.slice(0, 10)}::date ${m ? sql`and i.merchant_id = ${m}` : sql``}
    group by b.provider, b.status order by b.provider, b.status`,
  );
  const receivable = await many(
    db,
    sql`select a.provider, coalesce(sum(case when l.side = 'debit' then l.amount_minor else -l.amount_minor end), 0)::text as open_receivable_minor
    from accounting_accounts a join journal_lines l on l.account_id = a.id
    where a.kind = 'provider_receivable' ${m ? sql`and a.merchant_id = ${m}` : sql``} group by a.provider`,
  );
  const exceptions = await many(db, sql`select severity, status, count(*)::int as n, coalesce(sum(abs(difference_minor)), 0)::text as abs_difference_minor from reconciliation_exceptions where true ${m ? sql`and shop_id in (select id from shops where merchant_id = ${m})` : sql``} group by severity, status order by severity, status`);
  const billing = await many(db, sql`select status, count(*)::int as n from merchant_subscriptions ${m ? sql`where merchant_id = ${m}` : sql``} group by status`);

  const generatedAt = new Date().toISOString();
  await writeAudit(db, { shopId: null, actorUserId: actor.userId, action: "admin.lookup", entityType: "financial_report", entityId: m ?? null, requestId: actor.requestId, metadata: { from: f, to: t, merchantId: m ?? null } });
  const common = { currency: "MAD", unit: "minor (centimes)", scope: m ? { merchantId: m } : "platform", period: { from: f, to: t }, generatedAt };
  return {
    ...common,
    sections: {
      creditLedger: {
        domain: "A — merchant–customer credit ledger (what customers owe merchants; not money movement)",
        source: "ledger_transactions, customer_accounts",
        statuses: "Rows created in the period. Rows are always posted; a reversal is its own row with the opposite effect. Credits and payments are GROSS (reversed originals included); net_effect = Σ effect including reversals. outstanding = current Σ balance (all time, not period).",
        credits: n(credit.credits), creditMinor: n(credit.credit_minor),
        payments: n(credit.payments), paymentMinor: n(credit.payment_minor),
        reversals: n(credit.reversals), reversalEffectMinor: n(credit.reversal_effect_minor),
        netEffectMinor: n(credit.net_effect_minor),
        outstandingMinor: n(outstanding.outstanding_minor), owingAccounts: n(outstanding.owing_accounts),
      },
      paymentProcessing: {
        domain: "C — online payments through a provider (customer → merchant via provider)",
        source: "payments, payment_refunds",
        statuses: "verified = provider-confirmed (succeeded or later refunded); failed = failed|cancelled|expired; in_flight = initiated|pending|processing (EXCLUDED from volume); refunds counted when completed.",
        verified: n(pay.verified), verifiedMinor: n(pay.verified_minor), failed: n(pay.failed), inFlight: n(pay.in_flight), needsReview: n(pay.needs_review),
        refundsCompleted: n(refunds.completed), refundsCompletedMinor: n(refunds.completed_minor), refundsOpen: n(refunds.open), refundsFailed: n(refunds.failed),
      },
      settlement: {
        domain: "D — provider payouts to merchants, as reported by the provider (KREDI holds no funds)",
        source: "settlement_batches, settlement_items, journal (provider_receivable)",
        statuses: "Batches by settlement date and status; settled = provider reported paid. open_receivable = captured but not yet paid out (clearing journal, all time).",
        batches: settlement.map((r) => ({ provider: r.provider, status: r.status, batches: n(r.batches), grossMinor: n(r.gross_minor), feeMinor: n(r.fee_minor), netMinor: n(r.net_minor) })),
        openReceivable: receivable.map((r) => ({ provider: r.provider, openReceivableMinor: n(r.open_receivable_minor) })),
      },
      reconciliation: {
        domain: "C/D reconciliation exceptions (all time, current status)",
        source: "reconciliation_exceptions",
        exceptions: exceptions.map((r) => ({ severity: r.severity, status: r.status, count: n(r.n), absDifferenceMinor: n(r.abs_difference_minor) })),
      },
      platformBilling: {
        domain: "B — what merchants owe KREDI",
        source: "merchant_subscriptions",
        statuses: "Subscription status counts only. Invoices, billing payments and KREDI revenue: NOT BUILT (no billing collection).",
        subscriptions: billing.map((r) => ({ status: r.status, count: n(r.n) })),
        revenueMinor: null,
      },
    },
  };
}
