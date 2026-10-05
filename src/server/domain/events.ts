import "server-only";
import type { Executor } from "../db/client";
import { domainEvents } from "../db/schema";

/**
 * Financial domain events. Written inside the same database transaction as
 * the ledger change (outbox), so an event exists if and only if the change
 * committed. Consumers (notifications, receipts, analytics, integrations)
 * read `domain_events`; the ledger never waits for them.
 */
export type DomainEventType =
  | "CreditPosted"
  | "PaymentPosted"
  | "TransactionReversed"
  | "BalanceUpdated"
  | "CreditLimitReached"
  | "CreditLimitExceeded"
  | "CreditLimitChanged"
  | "DisputeOpened"
  | "DisputeStatusChanged"
  | "CustomerCreated"
  | "PaymentStatusChanged"
  | "DigitalPaymentSucceeded"
  | "DigitalPaymentFailed"
  | "PaymentRefunded";

export async function emit(
  db: Executor,
  e: { shopId: string; type: DomainEventType; aggregateType: "customer_account" | "ledger_transaction" | "dispute" | "payment"; aggregateId: string; payload: Record<string, unknown> },
): Promise<void> {
  await db.insert(domainEvents).values(e);
}
