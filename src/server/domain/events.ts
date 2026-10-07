import "server-only";
import type { Executor } from "../db/client";
import { domainEvents } from "../db/schema";
import { currentContext } from "../observability/context";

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
  | "PaymentRefunded"
  // Phase 17 financial events (docs/FINANCIAL_EVENT_ARCHITECTURE.md)
  | "ReconciliationExceptionCreated"
  | "SettlementRecorded"
  | "SettlementCompleted"
  // Phase 19 network events (docs/NETWORK_EVENT_ARCHITECTURE.md)
  | "NetworkConnectionCreated"
  | "NetworkConnectionRevoked"
  // Phase 20 commerce events (docs/COMMERCE_EVENT_ARCHITECTURE.md)
  | "ProductCreated"
  | "ProductUpdated"
  | "PriceChanged"
  | "SaleCompleted"
  | "SaleCancelled"
  | "SaleReturned"
  | "InventoryAdjusted"
  | "StockTransferred"
  | "OrderCreated"
  | "OrderStatusChanged"
  | "OrderCompleted"
  | "PurchaseOrderCreated"
  | "PurchaseOrderStatusChanged"
  | "PurchaseReceived"
  | "SupplierCreated"
  | "LowStockDetected";

export async function emit(
  db: Executor,
  e: { shopId: string; type: DomainEventType; aggregateType: "customer_account" | "ledger_transaction" | "dispute" | "payment" | "settlement_batch" | "reconciliation_exception" | "product" | "sale" | "stock" | "stock_transfer" | "order" | "purchase_order" | "supplier"; aggregateId: string; payload: Record<string, unknown> },
): Promise<void> {
  // Envelope (Phase 16 §28): id, type, schema version, time, tenant (shop) and the
  // request that caused it (correlation id = request id; trace id kept for tracing).
  const c = currentContext();
  await db.insert(domainEvents).values({ ...e, version: EVENT_SCHEMA_VERSION, correlationId: c?.requestId ?? null, traceId: c?.traceId ?? null });
}

export const EVENT_SCHEMA_VERSION = 1;
