import "server-only";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { Db, Executor } from "../db/client";
import { integrityFindings } from "../db/schema";
import { newReference } from "../secret";
import { log } from "../log";
import { AppError } from "../errors";
import type { Actor } from "../auth/context";
import { requireAdminPermission } from "../admin/core";
import { writeAudit } from "../domain/audit";

/**
 * Automated data-integrity monitoring (Phase 16 §65–§67).
 *
 * Set-based SQL (one statement per check, no per-account loop), so it runs
 * on a schedule at any size: incremental runs look only at accounts active
 * since `since`; a full run (`since` omitted) covers everything.
 *
 * Every violation becomes an integrity_findings row with a reference
 * (INT-…), an `integrity.violation` error log (the alert hook), and shows on
 * the health page. NOTHING is repaired: the ledger is immutable and a
 * mismatch is an incident for a person, never a number to overwrite.
 *
 * The per-account deep walk in domain/reconciliation.ts stays the
 * operator's tool for one shop; this is the platform-wide monitor.
 */
export type Severity = "critical" | "high" | "medium" | "low";
interface Violation {
  check: string;
  severity: Severity;
  shopId: string | null;
  entityType: string;
  entityId: string;
  detail: Record<string, unknown>;
}

type Rows<T> = { rows: T[] };
const rows = async <T>(db: Executor, q: ReturnType<typeof sql>): Promise<T[]> => ((await db.execute(q)) as unknown as Rows<T>).rows;

/** Accounts touched since `since` (or all). Used to scope the ledger checks. */
const accountScope = (since?: Date) => (since ? sql`and a.last_activity_at >= ${since.toISOString()}::timestamptz` : sql``);

export const CHECKS: Record<string, { severity: Severity; run: (db: Executor, since?: Date) => Promise<Violation[]> }> = {
  /** Cached balance ≠ sum of posted ledger effects. */
  balance_mismatch: {
    severity: "critical",
    run: async (db, since) =>
      (
        await rows<{ id: string; shop_id: string; stored: string; ledger: string }>(
          db,
          sql`select a.id, a.shop_id, a.balance_minor::text as stored, coalesce(s.total, 0)::text as ledger
              from customer_accounts a
              left join lateral (select sum(effect_minor) as total from ledger_transactions t where t.account_id = a.id and t.status = 'posted') s on true
              where a.balance_minor <> coalesce(s.total, 0) ${accountScope(since)}
              limit 1000`,
        )
      ).map((r) => ({ check: "balance_mismatch", severity: "critical", shopId: r.shop_id, entityType: "customer_account", entityId: r.id, detail: { storedMinor: Number(r.stored), ledgerMinor: Number(r.ledger) } })),
  },
  /** Running-balance chain: seq 1..n without gaps, balance_after = previous + effect. */
  ledger_chain_break: {
    severity: "critical",
    run: async (db, since) =>
      (
        await rows<{ account_id: string; shop_id: string; account_seq: number; detail: string }>(
          db,
          sql`select account_id, shop_id, account_seq,
                case when prev_seq is null and account_seq <> 1 then 'first seq ' || account_seq
                     when prev_seq is not null and account_seq <> prev_seq + 1 then 'gap after ' || prev_seq
                     else 'balance_after ' || balance_after_minor || ' <> ' || coalesce(prev_bal, 0) || ' + ' || effect_minor end as detail
              from (
                select t.account_id, t.shop_id, t.account_seq, t.balance_after_minor, t.effect_minor,
                  lag(t.account_seq) over w as prev_seq, lag(t.balance_after_minor) over w as prev_bal
                from ledger_transactions t
                where t.account_id in (select a.id from customer_accounts a where true ${accountScope(since)})
                window w as (partition by t.account_id order by t.account_seq)
              ) x
              where (prev_seq is null and account_seq <> 1)
                 or (prev_seq is not null and account_seq <> prev_seq + 1)
                 or balance_after_minor <> coalesce(prev_bal, 0) + effect_minor
              limit 1000`,
        )
      ).map((r) => ({ check: "ledger_chain_break", severity: "critical", shopId: r.shop_id, entityType: "customer_account", entityId: r.account_id, detail: { seq: r.account_seq, problem: r.detail } })),
  },
  /** A ledger row whose shop differs from its account's shop (tenant boundary). */
  ledger_tenant_mismatch: {
    severity: "critical",
    run: async (db, since) =>
      (
        await rows<{ id: string; shop_id: string; account_shop: string }>(
          db,
          sql`select t.id, t.shop_id, a.shop_id as account_shop
              from ledger_transactions t join customer_accounts a on a.id = t.account_id
              where t.shop_id <> a.shop_id ${accountScope(since)}
              limit 1000`,
        )
      ).map((r) => ({ check: "ledger_tenant_mismatch", severity: "critical", shopId: r.shop_id, entityType: "ledger_transaction", entityId: r.id, detail: { accountShopId: r.account_shop } })),
  },
  /** A digital payment linked to a ledger row that does not match it (amount, type, account). */
  payment_ledger_mismatch: {
    severity: "critical",
    run: async (db) =>
      (
        await rows<{ id: string; shop_id: string; p_amount: string; t_amount: string; t_type: string }>(
          db,
          sql`select p.id, p.shop_id, p.amount_minor::text as p_amount, t.amount_minor::text as t_amount, t.type::text as t_type
              from payments p join ledger_transactions t on t.id = p.ledger_transaction_id
              where t.amount_minor <> p.amount_minor or t.type <> 'payment' or t.account_id <> p.account_id or t.shop_id <> p.shop_id
              limit 1000`,
        )
      ).map((r) => ({ check: "payment_ledger_mismatch", severity: "critical", shopId: r.shop_id, entityType: "payment", entityId: r.id, detail: { paymentMinor: Number(r.p_amount), ledgerMinor: Number(r.t_amount), ledgerType: r.t_type } })),
  },
  /** Provider says succeeded, but no ledger posting after an hour (and not already flagged for review). */
  payment_not_posted: {
    severity: "high",
    run: async (db) =>
      (
        await rows<{ id: string; shop_id: string; ledger_status: string }>(
          db,
          sql`select id, shop_id, ledger_status from payments
              where status = 'succeeded' and ledger_status <> 'posted' and updated_at < now() - interval '1 hour'
              limit 1000`,
        )
      ).map((r) => ({ check: "payment_not_posted", severity: "high", shopId: r.shop_id, entityType: "payment", entityId: r.id, detail: { ledgerStatus: r.ledger_status } })),
  },
  /** A sync operation reported as applied whose ledger transaction does not exist. */
  sync_applied_missing_tx: {
    severity: "high",
    run: async (db) =>
      (
        await rows<{ id: string; shop_id: string; tx: string }>(
          db,
          sql`select o.id, o.shop_id, o.result ->> 'transactionId' as tx
              from sync_operations o
              where o.status = 'applied' and o.result ? 'transactionId'
                and o.last_received_at > now() - interval '7 days'
                and not exists (select 1 from ledger_transactions t where t.id = (o.result ->> 'transactionId')::uuid)
              limit 1000`,
        )
      ).map((r) => ({ check: "sync_applied_missing_tx", severity: "high", shopId: r.shop_id, entityType: "sync_operation", entityId: r.id, detail: { transactionId: r.tx } })),
  },
  /** Shop placed in a region of another organization (Phase 13 scope). */
  shop_region_scope: {
    severity: "high",
    run: async (db) =>
      (
        await rows<{ id: string; merchant_id: string; region_merchant: string }>(
          db,
          sql`select s.id, s.merchant_id, r.merchant_id as region_merchant from shops s join regions r on r.id = s.region_id where r.merchant_id <> s.merchant_id limit 1000`,
        )
      ).map((r) => ({ check: "shop_region_scope", severity: "high", shopId: r.id, entityType: "shop", entityId: r.id, detail: { regionMerchantId: r.region_merchant } })),
  },
  // ---- Phase 17 financial invariants (docs/FINANCIAL_INTEGRITY.md)
  /** Clearing journal: Σ debit = Σ credit per entry (also enforced at commit by a constraint trigger). */
  journal_unbalanced: {
    severity: "critical",
    run: async (db) =>
      (
        await rows<{ id: string; d: string; c: string }>(
          db,
          sql`select e.id, coalesce(sum(l.amount_minor) filter (where l.side = 'debit'), 0)::text as d, coalesce(sum(l.amount_minor) filter (where l.side = 'credit'), 0)::text as c
              from journal_entries e left join journal_lines l on l.entry_id = e.id
              group by e.id having coalesce(sum(l.amount_minor) filter (where l.side = 'debit'), 0) <> coalesce(sum(l.amount_minor) filter (where l.side = 'credit'), 0) or count(l.id) < 2
              limit 1000`,
        )
      ).map((r) => ({ check: "journal_unbalanced", severity: "critical", shopId: null, entityType: "journal_entry", entityId: r.id, detail: { debits: Number(r.d), credits: Number(r.c) } })),
  },
  /** Settlement batch totals = Σ items (gross, fees); net = gross − fees + adjustments is a DB CHECK. */
  settlement_batch_totals: {
    severity: "critical",
    run: async (db) =>
      (
        await rows<{ id: string; gross: string; fees: string; ig: string; if: string; n: number; ic: number }>(
          db,
          sql`select b.id, b.gross_minor::text as gross, b.fees_minor::text as fees, coalesce(sum(i.gross_minor), 0)::text as ig, coalesce(sum(i.fee_minor), 0)::text as if, b.item_count as n, count(i.id)::int as ic
              from settlement_batches b left join settlement_items i on i.batch_id = b.id
              group by b.id having b.gross_minor <> coalesce(sum(i.gross_minor), 0) or b.fees_minor <> coalesce(sum(i.fee_minor), 0) or b.item_count <> count(i.id)
              limit 1000`,
        )
      ).map((r) => ({ check: "settlement_batch_totals", severity: "critical", shopId: null, entityType: "settlement_batch", entityId: r.id, detail: { gross: Number(r.gross), fees: Number(r.fees), itemsGross: Number(r.ig), itemsFees: Number(r.if), itemCount: r.n, items: r.ic } })),
  },
  /** A settlement item attributed to a shop other than its payment's (tenant boundary in Domain D). */
  settlement_item_tenant: {
    severity: "critical",
    run: async (db) =>
      (
        await rows<{ id: string; shop_id: string | null; pshop: string }>(
          db,
          sql`select i.id, i.shop_id, p.shop_id as pshop from settlement_items i join payments p on p.id = i.payment_id
              where i.shop_id is distinct from p.shop_id or i.merchant_id is distinct from (select merchant_id from shops where id = p.shop_id) limit 1000`,
        )
      ).map((r) => ({ check: "settlement_item_tenant", severity: "critical", shopId: r.pshop, entityType: "settlement_item", entityId: r.id, detail: { itemShopId: r.shop_id } })),
  },
  /** Two payments claiming the same provider reference (one provider payment, two KREDI records). */
  duplicate_provider_reference: {
    severity: "critical",
    run: async (db) =>
      (
        await rows<{ ref: string; provider: string; n: number; ids: string[] }>(
          db,
          sql`select provider_reference as ref, provider, count(*)::int as n, array_agg(id) as ids from payments where provider_reference is not null group by provider, provider_reference having count(*) > 1 limit 1000`,
        )
      ).map((r) => ({ check: "duplicate_provider_reference", severity: "critical", shopId: null, entityType: "provider_reference", entityId: `${r.provider}:${r.ref}`, detail: { payments: r.ids } })),
  },
  /** Refund completed at the provider but the ledger payment was not reversed (and not under review). */
  refund_without_reversal: {
    severity: "high",
    run: async (db) =>
      (
        await rows<{ id: string; shop_id: string }>(
          db,
          sql`select r.id, p.shop_id from payment_refunds r join payments p on p.id = r.payment_id
              where r.status = 'completed' and r.reversal_transaction_id is null and p.ledger_transaction_id is not null and p.ledger_status <> 'needs_review' limit 1000`,
        )
      ).map((r) => ({ check: "refund_without_reversal", severity: "high", shopId: r.shop_id, entityType: "payment_refund", entityId: r.id, detail: {} })),
  },
  /** Payment marked refunded without a completed refund record (or the reverse). */
  refund_state_mismatch: {
    severity: "high",
    run: async (db) =>
      (
        await rows<{ id: string; shop_id: string; status: string }>(
          db,
          sql`select p.id, p.shop_id, p.status from payments p
              where (p.status = 'refunded') <> exists (select 1 from payment_refunds r where r.payment_id = p.id and r.status = 'completed') limit 1000`,
        )
      ).map((r) => ({ check: "refund_state_mismatch", severity: "high", shopId: r.shop_id, entityType: "payment", entityId: r.id, detail: { status: r.status } })),
  },
  /** An approved correction or adjustment stuck between approval and execution for more than an hour. */
  approval_stuck_executing: {
    severity: "high",
    run: async (db) =>
      (await rows<{ id: string; shop_id: string | null; kind: string }>(db, sql`select id, shop_id, kind from admin_approvals where status = 'executing' and decided_at < now() - interval '1 hour' limit 1000`)).map((r) => ({
        check: "approval_stuck_executing",
        severity: "high",
        shopId: r.shop_id,
        entityType: "admin_approval",
        entityId: r.id,
        detail: { kind: r.kind },
      })),
  },
  /** Data quality: a ledger row dated more than a day in the future. */
  future_dated_transaction: {
    severity: "medium",
    run: async (db, since) =>
      (
        await rows<{ id: string; shop_id: string; occurred_at: string }>(
          db,
          sql`select t.id, t.shop_id, t.occurred_at::text from ledger_transactions t join customer_accounts a on a.id = t.account_id
              where t.occurred_at > now() + interval '1 day' ${accountScope(since)} limit 1000`,
        )
      ).map((r) => ({ check: "future_dated_transaction", severity: "medium", shopId: r.shop_id, entityType: "ledger_transaction", entityId: r.id, detail: { occurredAt: r.occurred_at } })),
  },
  /** Data quality: customer phone not a Moroccan mobile in E.164 (+2126…/+2127…). */
  invalid_customer_phone: {
    severity: "low",
    run: async (db) =>
      (await rows<{ id: string }>(db, sql`select id from customers where phone !~ '^\\+212[67][0-9]{8}$' limit 1000`)).map((r) => ({
        check: "invalid_customer_phone",
        severity: "low",
        shopId: null,
        entityType: "customer",
        entityId: r.id,
        detail: {},
      })),
  },
};

const CHECK_TIMEOUT_MS = 300_000;

export interface IntegrityRunResult {
  scope: "incremental" | "full";
  checks: { check: string; violations: number; ms: number; error?: string }[];
  newFindings: number;
  openCritical: number;
}

/** Runs every check; records findings (dedup on open check+entity); never modifies financial data. */
export async function runIntegrityChecks(db: Db, opts: { since?: Date } = {}): Promise<IntegrityRunResult> {
  const out: IntegrityRunResult = { scope: opts.since ? "incremental" : "full", checks: [], newFindings: 0, openCritical: 0 };
  for (const [name, c] of Object.entries(CHECKS)) {
    const t = Date.now();
    try {
      // Read-only check with its own bounded budget: longer than the request timeout (15 s), never unbounded.
      const v = await db.transaction(async (tx) => {
        await tx.execute(sql.raw(`set local statement_timeout = ${CHECK_TIMEOUT_MS}`));
        return c.run(tx, opts.since);
      });
      out.checks.push({ check: name, violations: v.length, ms: Date.now() - t });
      for (const f of v) {
        const ins = await db
          .insert(integrityFindings)
          .values({ reference: newReference("INT"), check: f.check, severity: f.severity, shopId: f.shopId, entityType: f.entityType, entityId: f.entityId, detail: f.detail })
          .onConflictDoUpdate({ target: [integrityFindings.check, integrityFindings.entityId], targetWhere: sql`status <> 'resolved'`, set: { lastSeenAt: new Date(), detail: f.detail } })
          .returning({ reference: integrityFindings.reference, firstSeenAt: integrityFindings.firstSeenAt, lastSeenAt: integrityFindings.lastSeenAt });
        const r = ins[0]!;
        if (r.firstSeenAt.getTime() === r.lastSeenAt.getTime()) {
          out.newFindings++;
          // The alert hook: one error line per NEW violation, with its reference.
          log.error("integrity.violation", { check: f.check, severity: f.severity, reference: r.reference, shopId: f.shopId, entityType: f.entityType, entityId: f.entityId });
        }
      }
    } catch (error) {
      out.checks.push({ check: name, violations: 0, ms: Date.now() - t, error: "check_failed" });
      log.error("integrity.check_failed", { check: name, error });
    }
  }
  const [n] = await db.select({ n: sql<number>`count(*)::int` }).from(integrityFindings).where(and(eq(integrityFindings.severity, "critical"), inArray(integrityFindings.status, ["open", "acknowledged"])));
  out.openCritical = n?.n ?? 0;
  return out;
}

export async function integritySummary(db: Executor) {
  const bySeverity = await db
    .select({ severity: integrityFindings.severity, n: sql<number>`count(*)::int` })
    .from(integrityFindings)
    .where(inArray(integrityFindings.status, ["open", "acknowledged"]))
    .groupBy(integrityFindings.severity);
  const recent = await db
    .select({ reference: integrityFindings.reference, check: integrityFindings.check, severity: integrityFindings.severity, status: integrityFindings.status, shopId: integrityFindings.shopId, entityType: integrityFindings.entityType, entityId: integrityFindings.entityId, lastSeenAt: integrityFindings.lastSeenAt })
    .from(integrityFindings)
    .where(inArray(integrityFindings.status, ["open", "acknowledged"]))
    .orderBy(desc(integrityFindings.lastSeenAt))
    .limit(50);
  return { open: Object.fromEntries(bySeverity.map((r) => [r.severity, r.n])) as Partial<Record<Severity, number>>, recent };
}

/** Operator: acknowledge or resolve a finding (with a written resolution). Audited. */
export async function updateFinding(db: Db, actor: Actor, reference: string, input: { status: "acknowledged" | "resolved"; resolution?: string }) {
  requireAdminPermission(actor, "ledger.reconcile");
  if (input.status === "resolved" && !input.resolution?.trim()) throw new AppError("VALIDATION", { fields: { resolution: "required" } });
  const [row] = await db
    .update(integrityFindings)
    .set({ status: input.status, ...(input.status === "resolved" ? { resolvedAt: new Date(), resolvedBy: actor.userId, resolution: input.resolution!.trim() } : {}) })
    .where(and(eq(integrityFindings.reference, reference), inArray(integrityFindings.status, ["open", "acknowledged"])))
    .returning({ id: integrityFindings.id, shopId: integrityFindings.shopId });
  if (!row) throw new AppError("NOT_FOUND");
  await writeAudit(db, { shopId: row.shopId, actorUserId: actor.userId, action: "admin.integrity_run", entityType: "integrity_finding", entityId: row.id, requestId: actor.requestId, metadata: { reference, status: input.status } });
  return { reference, status: input.status };
}
