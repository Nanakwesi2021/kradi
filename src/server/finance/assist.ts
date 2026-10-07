import "server-only";
import { and, eq, gte, inArray, lte, ne } from "drizzle-orm";
import type { Db } from "../db/client";
import { paymentAttempts, payments, providerTransactions, reconciliationExceptions } from "../db/schema";
import type { Actor } from "../auth/context";
import { requireAdminPermission } from "../admin/core";
import { writeAudit } from "../domain/audit";

/**
 * Reconciliation assistance (Phase 18 §34–§35). READ-ONLY and deterministic:
 * it orders, groups, explains and suggests. It never moves an exception,
 * never matches a record, never touches a payment, ledger row, statement line
 * or settlement. A suggestion is something for a person to look at; acting
 * on it is the existing Phase 17 workflow (investigate → resolve / waive with
 * a written resolution, four-eyes above the threshold).
 *
 * Priority (recon-priority/1) = severity + amount + age + repetition points:
 *   severity  critical 50 · high 30 · medium 15 · low 5
 *   amount    5 × log10(MAD of |difference| or |amount|), capped at 25
 *   age       2 per day open, capped at 20
 *   repeat    1 per other open exception of the same type and provider in 7 days, capped at 10
 *   → CRITICAL ≥ 70 · HIGH ≥ 45 · MEDIUM ≥ 25 · LOW otherwise
 */
export const PRIORITY_VERSION = "recon-priority/1";
export type Priority = "CRITICAL" | "HIGH" | "MEDIUM" | "LOW";

const SEVERITY_POINTS: Record<string, number> = { critical: 50, high: 30, medium: 15, low: 5 };
const DAY = 86_400_000;

export function priorityOf(x: { severity: string; amountMinor: number | null; differenceMinor: number | null; createdAt: Date }, repeats: number, now: Date) {
  const money = Math.abs(x.differenceMinor || x.amountMinor || 0) / 100;
  const parts = {
    severity: SEVERITY_POINTS[x.severity] ?? 5,
    amount: money >= 1 ? Math.min(25, Math.round(5 * Math.log10(money) * 10) / 10) : 0,
    age: Math.min(20, Math.floor((now.getTime() - x.createdAt.getTime()) / DAY) * 2),
    repetition: Math.min(10, repeats),
  };
  const score = Math.round((parts.severity + parts.amount + parts.age + parts.repetition) * 10) / 10;
  const level: Priority = score >= 70 ? "CRITICAL" : score >= 45 ? "HIGH" : score >= 25 ? "MEDIUM" : "LOW";
  return { level, score, parts };
}

/** Plain explanation per exception type: what it means and the first check (RECONCILIATION_RUNBOOK). */
export const EXPLAIN: Record<string, { meaning: string; firstCheck: string }> = {
  missing_at_provider: { meaning: "KREDI holds this payment as verified, but the provider's statement has no capture for it.", firstCheck: "Trace the payment: did the provider ever confirm it? Re-import the next statement before escalating." },
  missing_in_kredi: { meaning: "The provider reports a capture that KREDI has no payment for.", firstCheck: "Look at the suggested attempts (same amount, close in time) and ask the provider." },
  status_mismatch: { meaning: "The provider captured money for a payment KREDI holds as failed, cancelled or expired.", firstCheck: "Re-verify with the provider. Never set the status by hand." },
  amount_mismatch: { meaning: "The provider's amount differs from KREDI's for the same reference.", firstCheck: "Compare both amounts in the detail; escalate to engineering and the provider." },
  currency_mismatch: { meaning: "The provider's currency differs from KREDI's (MAD only).", firstCheck: "Escalate: KREDI only accepts MAD." },
  duplicate_provider_txn: { meaning: "Two captures for one reference, or one statement id with different content.", firstCheck: "Ask the provider to refund the duplicate; resolve citing their reference." },
  ledger_missing: { meaning: "A verified payment is not yet posted to the credit ledger.", firstCheck: "Usually recovered automatically within 15 minutes; resolve once posted." },
  unexpected_refund: { meaning: "The provider refunded money KREDI did not refund.", firstCheck: "Check the provider dashboard for a refund made there directly." },
  unexpected_reversal: { meaning: "A chargeback or provider adjustment KREDI did not initiate.", firstCheck: "Record it with the merchant (dispute or correction)." },
  refund_mismatch: { meaning: "A KREDI refund differs from the provider's.", firstCheck: "Escalate." },
  settlement_total_mismatch: { meaning: "The provider's settlement report is internally inconsistent; it was not imported.", firstCheck: "Ask the provider for a corrected report." },
  fee_mismatch: { meaning: "The fee charged differs from the fee schedule in force at the payment.", firstCheck: "Check whether the contract changed; never edit the old schedule." },
  delayed_settlement: { meaning: "A verified payment has not been settled within the expected days.", firstCheck: "Wait one more cycle; above 7 days ask the provider." },
};

export interface Suggestion {
  kind: "payment_attempt" | "provider_transaction";
  id: string;
  reference: string | null;
  amountMinor: number;
  at: string;
  hoursApart: number;
  status: string;
  why: string;
}

/** Candidates for a person to compare. Same provider, same amount, within ±48 h. Never applied. */
async function suggestionsFor(db: Db, x: typeof reconciliationExceptions.$inferSelect): Promise<Suggestion[]> {
  const amt = x.amountMinor ?? x.expectedMinor;
  if (!amt) return [];
  // Reference time: the statement line (missing in KREDI) or the payment (missing at the provider).
  let around = x.createdAt;
  if (x.type === "missing_in_kredi" && x.externalReference) {
    const [l] = await db.select({ at: providerTransactions.occurredAt }).from(providerTransactions).where(and(eq(providerTransactions.provider, x.provider), eq(providerTransactions.providerTxnId, x.externalReference))).limit(1);
    if (l) around = l.at;
  } else if (x.paymentId) {
    const [p] = await db.select({ at: payments.succeededAt, created: payments.createdAt }).from(payments).where(eq(payments.id, x.paymentId)).limit(1);
    if (p) around = p.at ?? p.created;
  }
  const lo = new Date(around.getTime() - 2 * DAY), hi = new Date(around.getTime() + 2 * DAY);
  const hours = (d: Date) => Math.round((Math.abs(d.getTime() - around.getTime()) / 3_600_000) * 10) / 10;
  if (x.type === "missing_in_kredi") {
    const rows = await db
      .select({ id: paymentAttempts.id, ref: paymentAttempts.providerReference, at: paymentAttempts.createdAt, status: payments.status, amount: payments.amountMinor })
      .from(paymentAttempts)
      .innerJoin(payments, eq(payments.id, paymentAttempts.paymentId))
      .where(and(eq(payments.provider, x.provider), eq(payments.amountMinor, Math.abs(amt)), gte(paymentAttempts.createdAt, lo), lte(paymentAttempts.createdAt, hi)))
      .limit(5);
    return rows.map((r) => ({ kind: "payment_attempt" as const, id: r.id, reference: r.ref, amountMinor: r.amount, at: r.at.toISOString(), hoursApart: hours(r.at), status: r.status, why: "same provider and amount, close in time" }));
  }
  if (x.type === "missing_at_provider") {
    const rows = await db
      .select()
      .from(providerTransactions)
      .where(and(eq(providerTransactions.provider, x.provider), eq(providerTransactions.amountMinor, Math.abs(amt)), gte(providerTransactions.occurredAt, lo), lte(providerTransactions.occurredAt, hi), x.externalReference ? ne(providerTransactions.providerTxnId, x.externalReference) : undefined))
      .limit(5);
    return rows.map((r) => ({ kind: "provider_transaction" as const, id: r.id, reference: r.providerReference, amountMinor: r.amountMinor, at: r.occurredAt.toISOString(), hoursApart: hours(r.occurredAt), status: r.status, why: "same provider and amount on the statement, different reference" }));
  }
  return [];
}

/** The finance team's queue: open exceptions with priority, explanation, groups and suggestions. Audited (a money view). */
export async function reconciliationAssist(db: Db, actor: Actor, opts: { now?: Date; limit?: number } = {}) {
  requireAdminPermission(actor, "finance.view");
  const now = opts.now ?? new Date();
  const open = await db.select().from(reconciliationExceptions).where(inArray(reconciliationExceptions.status, ["open", "investigating", "escalated"])).limit(2_000);
  const weekAgo = now.getTime() - 7 * DAY;
  const same = (x: (typeof open)[number]) => open.filter((y) => y.id !== x.id && y.type === x.type && y.provider === x.provider && y.createdAt.getTime() >= weekAgo).length;
  const ranked = open
    .map((x) => ({ x, p: priorityOf(x, same(x), now) }))
    .sort((a, b) => b.p.score - a.p.score || a.x.createdAt.getTime() - b.x.createdAt.getTime())
    .slice(0, opts.limit ?? 100);
  const items = [];
  for (const { x, p } of ranked) {
    items.push({
      reference: x.reference,
      type: x.type,
      severity: x.severity,
      status: x.status,
      provider: x.provider,
      amountMinor: x.amountMinor,
      differenceMinor: x.differenceMinor,
      createdAt: x.createdAt.toISOString(),
      priority: p.level,
      score: p.score,
      scoreParts: p.parts,
      explanation: EXPLAIN[x.type] ?? { meaning: "See the exception detail.", firstCheck: "Follow RECONCILIATION_RUNBOOK." },
      suggestions: p.level === "LOW" ? [] : await suggestionsFor(db, x),
    });
  }
  const groupMap = new Map<string, { type: string; provider: string; day: string; count: number; totalDifferenceMinor: number }>();
  for (const x of open) {
    const day = x.createdAt.toISOString().slice(0, 10);
    const k = `${x.type}|${x.provider}|${day}`;
    const g = groupMap.get(k) ?? { type: x.type, provider: x.provider, day, count: 0, totalDifferenceMinor: 0 };
    g.count++;
    g.totalDifferenceMinor += Math.abs(x.differenceMinor ?? 0);
    groupMap.set(k, g);
  }
  await writeAudit(db, { shopId: null, actorUserId: actor.userId, action: "intelligence.reconciliation_assist_viewed", entityType: "reconciliation", entityId: null, requestId: actor.requestId, metadata: { open: open.length, shown: items.length, version: PRIORITY_VERSION } });
  const counts = { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0 } as Record<Priority, number>;
  for (const { p } of open.map((x) => ({ p: priorityOf(x, same(x), now) }))) counts[p.level]++;
  return {
    version: PRIORITY_VERSION,
    generatedAt: now.toISOString(),
    dataThrough: now.toISOString(),
    open: open.length,
    counts,
    groups: [...groupMap.values()].filter((g) => g.count > 1).sort((a, b) => b.count - a.count).slice(0, 20),
    items,
    note: "Suggestions are candidates to compare, never matches. Acting on one is the normal exception workflow.",
  };
}

