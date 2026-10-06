import "server-only";
import { AppError } from "../errors";

/**
 * Financial state machines (Phase 17 §7). Each lifecycle is a closed set
 * of states and allowed moves; every service changes state through
 * `assertTransition` plus a conditional UPDATE (… where status = from), so an
 * illegal or concurrent move changes nothing. The payment machine lives in
 * domain/payments.ts (PAYMENT_TRANSITIONS, Phase 5) and is re-exported here.
 */
export { PAYMENT_TRANSITIONS } from "../domain/payments";

export const REFUND_TRANSITIONS = {
  requested: ["approved", "cancelled"],
  approved: ["processing", "cancelled"],
  processing: ["completed", "failed", "processing"], // processing → processing: another provider check
  completed: [],
  failed: [],
  cancelled: [],
} as const;

export const SETTLEMENT_TRANSITIONS = {
  created: ["pending", "failed"],
  pending: ["processing", "failed"],
  processing: ["settled", "failed"],
  settled: ["reversed"],
  failed: ["pending"],
  reversed: [],
} as const;

export const RECONCILIATION_TRANSITIONS = {
  open: ["matched", "partially_matched", "exception"],
  matched: ["closed"],
  partially_matched: ["exception", "resolved"],
  exception: ["resolved"],
  resolved: ["closed"],
  closed: [],
} as const;

export const EXCEPTION_TRANSITIONS = {
  open: ["investigating", "resolved", "waived", "escalated"],
  investigating: ["resolved", "waived", "escalated"],
  escalated: ["investigating", "resolved", "waived"],
  resolved: [],
  waived: [],
} as const;

export const PERIOD_TRANSITIONS = {
  open: ["closing"],
  closing: ["closed", "open"],
  closed: [],
} as const;

type Machine = Record<string, readonly string[]>;
export type RefundStatus = keyof typeof REFUND_TRANSITIONS;
export type SettlementStatus = keyof typeof SETTLEMENT_TRANSITIONS;
export type ReconciliationStatus = keyof typeof RECONCILIATION_TRANSITIONS;
export type ExceptionStatus = keyof typeof EXCEPTION_TRANSITIONS;
export type PeriodStatus = keyof typeof PERIOD_TRANSITIONS;

export function canTransition(machine: Machine, from: string, to: string): boolean {
  return (machine[from] ?? []).includes(to);
}

/** Throws INVALID_STATE (409) for a move the machine does not allow. */
export function assertTransition(machine: Machine, from: string, to: string, what: string): void {
  if (!canTransition(machine, from, to)) throw new AppError("INVALID_STATE", { reason: "illegal_transition", entity: what, from, to });
}
