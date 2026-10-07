/**
 * KREDI database schema (PostgreSQL).
 *
 * Money: every amount is an integer number of centimes ("minor units") with an
 * explicit currency column. Columns are bigint in Postgres and mapped to JS
 * numbers; the domain layer rejects anything outside Number.MAX_SAFE_INTEGER.
 *
 * Tenancy: the tenant boundary is the shop. Every tenant-owned row carries
 * shop_id, and every domain query filters by the shop resolved from the
 * server-side session, never by an id supplied by the client.
 *
 * Immutability: ledger_transactions and audit_logs are append-only. A trigger
 * in the migration rejects UPDATE and DELETE on both tables.
 */
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const id = () => uuid("id").primaryKey().defaultRandom();
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const money = (name: string) => bigint(name, { mode: "number" });

export const localeEnum = pgEnum("locale", ["fr", "ar", "en"]);
export const userStatusEnum = pgEnum("user_status", ["active", "suspended"]);
export const recordStatusEnum = pgEnum("record_status", ["active", "suspended", "closed"]);
export const staffRoleEnum = pgEnum("staff_role", ["owner", "manager", "staff"]);
export const txTypeEnum = pgEnum("tx_type", ["credit", "payment", "reversal", "adjustment"]);
export const txStatusEnum = pgEnum("tx_status", ["pending", "posted", "failed", "cancelled"]);
export const txSourceEnum = pgEnum("tx_source", ["merchant_app", "offline_sync", "customer_app", "payment_provider", "admin_correction"]);
/**
 * Merchant lifecycle (Phase 7 §12). See docs/architecture.md › Administration.
 * pending      created, awaiting review (reserved: onboarding is self-service today)
 * active       full use
 * restricted   can sign in, read, record payments; no new credit, cash sale or customer
 * suspended    temporarily stopped by KREDI: no merchant activity, nothing synced
 * deactivated  closed for good (by request or decision); history kept
 * rejected     application refused; never active
 */
export const merchantStatusEnum = pgEnum("merchant_status", ["pending", "active", "restricted", "suspended", "deactivated", "rejected"]);
/** Phase 7 §4: explicit platform roles; there is no single unrestricted admin. */
export const adminRoleEnum = pgEnum("admin_role", [
  "platform_owner",
  "platform_admin",
  "operations_admin",
  "support_admin",
  "finance_admin",
  "security_admin",
  "analytics_admin",
]);
export const supportCategoryEnum = pgEnum("support_category", [
  "account_access",
  "transaction_issue",
  "payment_issue",
  "notification_issue",
  "sync_issue",
  "dispute",
  "merchant_account",
  "other",
]);
export const supportPriorityEnum = pgEnum("support_priority", ["low", "normal", "high", "urgent"]);
export const supportStatusEnum = pgEnum("support_status", ["open", "in_progress", "waiting_for_user", "waiting_for_provider", "resolved", "closed"]);
export const cohortStatusEnum = pgEnum("cohort_status", ["invited", "onboarding", "active", "paused", "completed", "exited"]);
export const incidentSeverityEnum = pgEnum("incident_severity", ["p1", "p2", "p3", "p4"]);
export const incidentStatusEnum = pgEnum("incident_status", ["investigating", "identified", "monitoring", "resolved"]);
export const platformServiceEnum = pgEnum("platform_service", ["api", "database", "payments", "notifications", "sync", "admin"]);
export const paymentMethodEnum = pgEnum("payment_method", ["cash", "card", "mobile_wallet", "bank_transfer", "other"]);
/** Digital payment lifecycle (Phase 5, docs/payments.md). "reversed" is legacy and unused. */
export const paymentStatusEnum = pgEnum("payment_status", [
  "pending",
  "succeeded",
  "failed",
  "reversed",
  "initiated",
  "processing",
  "cancelled",
  "expired",
  "refunded",
]);
export const otpPurposeEnum = pgEnum("otp_purpose", ["login"]);
/** delivered is written only from a provider delivery receipt, never assumed. State machine: docs/notifications.md. */
export const notificationStatusEnum = pgEnum("notification_status", ["queued", "sent", "delivered", "failed", "skipped", "processing", "retrying"]);
export const notificationChannelEnum = pgEnum("notification_channel", ["sms", "whatsapp", "email", "push"]);
export const disputeStatusEnum = pgEnum("dispute_status", ["open", "under_review", "resolved", "rejected"]);
export const reconciliationResultEnum = pgEnum("reconciliation_result", ["match", "mismatch"]);

// ---------------------------------------------------------------- identity

export const users = pgTable("users", {
  id: id(),
  phone: text("phone").notNull().unique(), // E.164, e.g. +212661234567
  name: text("name"),
  /** preferred_language (Phase 5 §53). Always written explicitly by the app
   * (resolved locale); the DB default cannot use a value added in the same migration. */
  locale: localeEnum("locale").notNull().default("fr"),
  status: userStatusEnum("status").notNull().default("active"),
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const otpChallenges = pgTable(
  "otp_challenges",
  {
    id: id(),
    phone: text("phone").notNull(),
    purpose: otpPurposeEnum("purpose").notNull().default("login"),
    codeHash: text("code_hash").notNull(),
    attempts: integer("attempts").notNull().default(0),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("otp_phone_created_idx").on(t.phone, t.createdAt)],
);

export const sessions = pgTable(
  "sessions",
  {
    id: id(),
    userId: uuid("user_id").notNull().references(() => users.id),
    tokenHash: text("token_hash").notNull().unique(),
    userAgent: text("user_agent"),
    createdAt: createdAt(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    /** Last time the person proved possession of their phone (login or step-up OTP). */
    reauthenticatedAt: timestamp("reauthenticated_at", { withTimezone: true }),
    /** Client address at login, for session review (Phase 7 §54). */
    ip: text("ip"),
    /** Phase 13: the shop this session works in. Re-validated against staff membership on every request. */
    activeShopId: uuid("active_shop_id"),
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
);

// ---------------------------------------------------------------- merchant / shop

export const merchants = pgTable("merchants", {
  id: id(),
  ownerUserId: uuid("owner_user_id").notNull().references(() => users.id),
  businessName: text("business_name").notNull(),
  status: merchantStatusEnum("status").notNull().default("active"),
  /** Why the current status was set by KREDI (suspension, restriction…). */
  statusReason: text("status_reason"),
  statusChangedAt: timestamp("status_changed_at", { withTimezone: true }),
  /** Phase 13: country and currency of the organization, fixed for the Morocco product (CHECKs in migration 0013). */
  country: text("country").notNull().default("MA"),
  currency: text("currency").notNull().default("MAD"),
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Phase 13: optional grouping of an organization's shops. Never owns money. */
export const regions = pgTable(
  "regions",
  {
    id: id(),
    merchantId: uuid("merchant_id").notNull().references(() => merchants.id),
    name: text("name").notNull(),
    status: recordStatusEnum("status").notNull().default("active"),
    createdBy: uuid("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("regions_merchant_name_uq").on(t.merchantId, t.name), uniqueIndex("regions_id_merchant_uq").on(t.id, t.merchantId)],
);

export const shops = pgTable(
  "shops",
  {
    id: id(),
    merchantId: uuid("merchant_id").notNull().references(() => merchants.id),
    name: text("name").notNull(),
    addressArea: text("address_area"),
    currency: text("currency").notNull().default("MAD"),
    timezone: text("timezone").notNull().default("Africa/Casablanca"),
    status: recordStatusEnum("status").notNull().default("active"),
    /** null = no default limit (unlimited) for new customers */
    defaultCreditLimitMinor: money("default_credit_limit_minor"),
    overdueAfterDays: integer("overdue_after_days").notNull().default(30),
    /** owner may push a customer above their limit (with audit) */
    allowOwnerOverLimit: boolean("allow_owner_over_limit").notNull().default(true),
    notifyCustomers: boolean("notify_customers").notNull().default(true),
    /** hard cap for one transaction, guards against typos (10 000,00 MAD) */
    maxTransactionMinor: money("max_transaction_minor").notNull().default(1_000_000),
    /** Phase 13: optional region of the same organization (composite FK in migration 0013). */
    regionId: uuid("region_id"),
    /** Phase 19: synthetic shop for partner testing. Sandbox partners can only reach these; production partners never can. */
    isSandbox: boolean("is_sandbox").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check("shops_currency_mad", sql`${t.currency} = 'MAD'`), index("shops_merchant_region_idx").on(t.merchantId, t.regionId)],
);

export const staffMembers = pgTable(
  "staff_members",
  {
    id: id(),
    shopId: uuid("shop_id").notNull().references(() => shops.id),
    userId: uuid("user_id").notNull().references(() => users.id),
    role: staffRoleEnum("role").notNull(),
    displayName: text("display_name").notNull(),
    status: recordStatusEnum("status").notNull().default("active"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("staff_shop_user_uq").on(t.shopId, t.userId), index("staff_user_idx").on(t.userId)],
);

// ---------------------------------------------------------------- customers

/** A person, identified by phone. Holds no shop data and no name, so one
 * merchant can never learn what another merchant calls this customer. */
export const customers = pgTable("customers", {
  id: id(),
  phone: text("phone").notNull().unique(),
  /** The person's own choices, set from the customer app. Transactional
   * messages only; KREDI sends no marketing through this channel. */
  smsOptOut: boolean("sms_opt_out").notNull().default(false),
  whatsappOptIn: boolean("whatsapp_opt_in").notNull().default(false),
  /** Language the customer chose in the customer app; null = use the shop's. */
  preferredLocale: localeEnum("preferred_locale"),
  /** Preferred channel; used only if that channel is configured, else SMS. */
  preferredChannel: notificationChannelEnum("preferred_channel").notNull().default("sms"),
  /** Optional, for transactional email (receipts, account access) when email is configured. */
  email: text("email"),
  createdAt: createdAt(),
});

/** The customer's account at one shop (the "page" in the carnet). */
export const customerAccounts = pgTable(
  "customer_accounts",
  {
    id: id(),
    shopId: uuid("shop_id").notNull().references(() => shops.id),
    customerId: uuid("customer_id").notNull().references(() => customers.id),
    displayName: text("display_name").notNull(),
    /** displayName folded for search (case, accents, Arabic letter variants); see lib/search.ts. */
    nameSearch: text("name_search").notNull().default(""),
    /** Short practical note ("paie le vendredi"). Never a score; ≤ 200 chars. */
    notes: text("notes"),
    /** null = unlimited */
    creditLimitMinor: money("credit_limit_minor"),
    /** Cached sum of posted ledger effects. Written only by the ledger service
     * inside the same DB transaction as the ledger insert (row locked). */
    balanceMinor: money("balance_minor").notNull().default(0),
    currency: text("currency").notNull().default("MAD"),
    status: recordStatusEnum("status").notNull().default("active"),
    lastPaymentAt: timestamp("last_payment_at", { withTimezone: true }),
    lastActivityAt: timestamp("last_activity_at", { withTimezone: true }),
    createdBy: uuid("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    /** Operation id of an offline creation (Phase 6): a retried sync returns this account instead of a duplicate. */
    clientOperationId: text("client_operation_id"),
  },
  (t) => [
    uniqueIndex("accounts_shop_customer_uq").on(t.shopId, t.customerId),
    uniqueIndex("accounts_shop_client_op_uq").on(t.shopId, t.clientOperationId),
    /** Target of the composite FK that binds every ledger row to its account's shop. */
    uniqueIndex("accounts_id_shop_uq").on(t.id, t.shopId),
    index("accounts_shop_balance_idx").on(t.shopId, t.balanceMinor, t.id),
    index("accounts_shop_name_idx").on(t.shopId, t.displayName),
    index("accounts_shop_name_search_idx").on(t.shopId, t.nameSearch),
    index("accounts_shop_activity_idx").on(t.shopId, t.lastActivityAt),
    check("accounts_limit_nonneg", sql`${t.creditLimitMinor} is null or ${t.creditLimitMinor} >= 0`),
    /** Decision D-11: no prepaid credit, a customer never has a negative balance. */
    check("accounts_balance_nonneg", sql`${t.balanceMinor} >= 0`),
    check("accounts_currency_mad", sql`${t.currency} = 'MAD'`),
  ],
);

// ---------------------------------------------------------------- ledger

export const ledgerTransactions = pgTable(
  "ledger_transactions",
  {
    id: id(),
    shopId: uuid("shop_id").notNull().references(() => shops.id),
    accountId: uuid("account_id").notNull(),
    /** 1, 2, 3… per account, in posting order. With balance_after it forms a
     * chain the database verifies on insert (see migration 0002). */
    accountSeq: bigint("account_seq", { mode: "number" }).notNull(),
    type: txTypeEnum("type").notNull(),
    /** Always positive. */
    amountMinor: money("amount_minor").notNull(),
    /** Signed impact on what the customer owes: credit > 0, payment < 0. */
    effectMinor: money("effect_minor").notNull(),
    /** Account balance immediately after this transaction was posted. */
    balanceAfterMinor: money("balance_after_minor").notNull(),
    currency: text("currency").notNull().default("MAD"),
    /** Stored status is "posted" for every row written today. "Reversed" is
     * derived from the existence of a reversal row (the original never changes). */
    status: txStatusEnum("status").notNull().default("posted"),
    /** Human-readable reference shown on receipts (e.g. K-7F3A2Q9C). */
    reference: text("reference").notNull().unique(),
    note: text("note"),
    paymentMethod: paymentMethodEnum("payment_method"),
    /** For reversals: the transaction being reversed (same account, enforced). */
    reversesTransactionId: uuid("reverses_transaction_id").unique(),
    reason: text("reason"),
    source: txSourceEnum("source").notNull(),
    /** Idempotency key, mandatory, unique per shop. */
    clientOperationId: text("client_operation_id").notNull(),
    /** When the merchant recorded it on the phone (offline operations). */
    clientRecordedAt: timestamp("client_recorded_at", { withTimezone: true }),
    deviceId: text("device_id"),
    sessionId: uuid("session_id"),
    metadata: jsonb("metadata").notNull().default({}),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
    postedAt: timestamp("posted_at", { withTimezone: true }).notNull().defaultNow(),
    createdBy: uuid("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("ledger_shop_client_op_uq").on(t.shopId, t.clientOperationId),
    uniqueIndex("ledger_account_seq_uq").on(t.accountId, t.accountSeq),
    /** Target of the reversal FK (a reversal must stay inside the account). */
    uniqueIndex("ledger_id_account_uq").on(t.id, t.accountId),
    index("ledger_shop_created_idx").on(t.shopId, t.createdAt, t.id),
    foreignKey({
      name: "ledger_account_shop_fk",
      columns: [t.accountId, t.shopId],
      foreignColumns: [customerAccounts.id, customerAccounts.shopId],
    }),
    foreignKey({
      name: "ledger_reverses_same_account_fk",
      columns: [t.reversesTransactionId, t.accountId],
      foreignColumns: [t.id, t.accountId],
    }),
    check("ledger_amount_positive", sql`${t.amountMinor} > 0`),
    check("ledger_currency_mad", sql`${t.currency} = 'MAD'`),
    check("ledger_seq_positive", sql`${t.accountSeq} > 0`),
    check(
      "ledger_effect_sign",
      sql`(${t.type} = 'credit' and ${t.effectMinor} = ${t.amountMinor})
       or (${t.type} = 'payment' and ${t.effectMinor} = -${t.amountMinor})
       or (${t.type} in ('reversal','adjustment') and abs(${t.effectMinor}) = ${t.amountMinor})`,
    ),
    check(
      "ledger_reversal_link",
      sql`(${t.type} = 'reversal') = (${t.reversesTransactionId} is not null)`,
    ),
    check("ledger_payment_method", sql`(${t.type} = 'payment') = (${t.paymentMethod} is not null)`),
  ],
);

/** Cash sales: counted in "ventes du jour", never touch a customer account. */
export const cashSales = pgTable(
  "cash_sales",
  {
    id: id(),
    shopId: uuid("shop_id").notNull().references(() => shops.id),
    amountMinor: money("amount_minor").notNull(),
    currency: text("currency").notNull().default("MAD"),
    note: text("note"),
    clientOperationId: text("client_operation_id"),
    createdBy: uuid("created_by").notNull().references(() => users.id),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("cash_sales_shop_client_op_uq").on(t.shopId, t.clientOperationId),
    index("cash_sales_shop_created_idx").on(t.shopId, t.createdAt),
    check("cash_sales_amount_positive", sql`${t.amountMinor} > 0`),
  ],
);

/**
 * A customer's request to pay part or all of their balance online (Phase 5).
 * Provider state lives here and in payment_attempts; the ledger is touched
 * only once, after the provider confirmed the payment and amount/currency
 * matched, with client_operation_id = payments.id (idempotent).
 */
export const payments = pgTable(
  "payments",
  {
    id: id(),
    shopId: uuid("shop_id").notNull().references(() => shops.id),
    accountId: uuid("account_id").notNull().references(() => customerAccounts.id),
    provider: text("provider").notNull(),
    /** Provider reference of the attempt that succeeded (or the latest attempt). */
    providerReference: text("provider_reference"),
    amountMinor: money("amount_minor").notNull(),
    currency: text("currency").notNull().default("MAD"),
    /** Always written explicitly (starts at "initiated"); see users.locale for why the default is old. */
    status: paymentStatusEnum("status").notNull().default("pending"),
    /** Client idempotency key: one payment per key and initiator. */
    idempotencyKey: text("idempotency_key").notNull().unique(),
    ledgerTransactionId: uuid("ledger_transaction_id").references(() => ledgerTransactions.id),
    /** not_posted | posted | needs_review (provider took money that could not be posted). */
    ledgerStatus: text("ledger_status").notNull().default("not_posted"),
    reviewReason: text("review_reason"),
    refundedMinor: money("refunded_minor").notNull().default(0),
    failureReason: text("failure_reason"),
    initiatedBy: uuid("initiated_by").notNull().references(() => users.id),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    succeededAt: timestamp("succeeded_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("payments_amount_positive", sql`${t.amountMinor} > 0`),
    check("payments_currency_mad", sql`${t.currency} = 'MAD'`),
    check("payments_refund_bounded", sql`${t.refundedMinor} >= 0 and ${t.refundedMinor} <= ${t.amountMinor}`),
    index("payments_shop_created_idx").on(t.shopId, t.createdAt),
    index("payments_account_idx").on(t.accountId, t.createdAt),
    index("payments_status_idx").on(t.status, t.expiresAt),
    uniqueIndex("payments_ledger_tx_uq").on(t.ledgerTransactionId),
  ],
);

/** One call to the provider for a payment (first try or retry). */
export const paymentAttempts = pgTable(
  "payment_attempts",
  {
    id: id(),
    paymentId: uuid("payment_id").notNull().references(() => payments.id),
    attemptNo: integer("attempt_no").notNull(),
    provider: text("provider").notNull(),
    providerReference: text("provider_reference"),
    status: paymentStatusEnum("status").notNull().default("pending"),
    /** Sent to the provider so a retried create call never opens two sessions. */
    idempotencyKey: text("idempotency_key").notNull().unique(),
    checkoutUrl: text("checkout_url"),
    failureReason: text("failure_reason"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("payment_attempts_no_uq").on(t.paymentId, t.attemptNo),
    uniqueIndex("payment_attempts_provider_ref_uq").on(t.provider, t.providerReference),
  ],
);

/** Append-only history of payment state changes (who/what moved it, from → to). */
export const paymentEvents = pgTable(
  "payment_events",
  {
    id: id(),
    paymentId: uuid("payment_id").notNull().references(() => payments.id),
    attemptId: uuid("attempt_id").references(() => paymentAttempts.id),
    fromStatus: text("from_status"),
    toStatus: text("to_status").notNull(),
    source: text("source").notNull(), // customer | webhook | provider_check | expiry | reconciliation | admin | merchant
    detail: jsonb("detail").notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [index("payment_events_payment_idx").on(t.paymentId, t.createdAt)],
);

/** Every webhook received, accepted or not (traceability, replay protection). */
export const paymentWebhooks = pgTable(
  "payment_webhooks",
  {
    id: id(),
    provider: text("provider").notNull(),
    providerEventId: text("provider_event_id"),
    signatureValid: boolean("signature_valid").notNull(),
    /** accepted | duplicate | rejected | ignored */
    outcome: text("outcome").notNull(),
    rejectReason: text("reject_reason"),
    providerReference: text("provider_reference"),
    paymentId: uuid("payment_id").references(() => payments.id),
    attemptId: uuid("attempt_id").references(() => paymentAttempts.id),
    shopId: uuid("shop_id").references(() => shops.id),
    /** Parsed event fields only (no raw body, no card data). */
    payload: jsonb("payload").notNull().default({}),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    processingMs: integer("processing_ms"),
  },
  (t) => [
    uniqueIndex("payment_webhooks_event_uq").on(t.provider, t.providerEventId),
    index("payment_webhooks_received_idx").on(t.receivedAt),
    index("payment_webhooks_payment_idx").on(t.paymentId),
  ],
);

/** Money returned through the provider. Distinct from a ledger reversal (which it then triggers). */
export const paymentRefunds = pgTable(
  "payment_refunds",
  {
    id: id(),
    paymentId: uuid("payment_id").notNull().references(() => payments.id),
    amountMinor: money("amount_minor").notNull(),
    /** requested → approved → processing → completed | failed | cancelled (finance/state.ts). Rows are never deleted. */
    status: text("status").notNull().default("requested"),
    providerReference: text("provider_reference"),
    reversalTransactionId: uuid("reversal_transaction_id").references(() => ledgerTransactions.id),
    requestedBy: uuid("requested_by").notNull().references(() => users.id),
    approvedBy: uuid("approved_by").references(() => users.id),
    failureReason: text("failure_reason"),
    idempotencyKey: text("idempotency_key"),
    attempts: integer("attempts").notNull().default(0),
    correlationId: text("correlation_id"),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [
    check("payment_refunds_amount_positive", sql`${t.amountMinor} > 0`),
    check("payment_refunds_status_chk", sql`${t.status} in ('requested','approved','processing','completed','failed','cancelled')`),
    uniqueIndex("payment_refunds_one_live_per_payment").on(t.paymentId).where(sql`status not in ('failed','cancelled')`),
    uniqueIndex("payment_refunds_idempotency_uq").on(t.idempotencyKey),
  ],
);

/** Payment ↔ provider ↔ ledger reconciliation findings. Never auto-repaired. */
export const paymentReconciliationFindings = pgTable(
  "payment_reconciliation_findings",
  {
    id: id(),
    runId: uuid("run_id").notNull(),
    paymentId: uuid("payment_id").references(() => payments.id),
    ledgerTransactionId: uuid("ledger_transaction_id"),
    result: reconciliationResultEnum("result").notNull(),
    kind: text("kind").notNull(), // provider_status | provider_amount | provider_currency | ledger_missing | ledger_amount | ledger_orphan | provider_unreachable
    kredi: jsonb("kredi").notNull().default({}),
    provider: jsonb("provider").notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [index("payment_recon_run_idx").on(t.runId, t.result)],
);

/** Replay protection for money-moving requests (online and offline sync). */
export const idempotencyKeys = pgTable(
  "idempotency_keys",
  {
    id: id(),
    scope: text("scope").notNull(), // shop id or user id
    key: text("key").notNull(),
    requestHash: text("request_hash").notNull(),
    responseJson: jsonb("response_json").notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("idem_scope_key_uq").on(t.scope, t.key)],
);

// ---------------------------------------------------------------- qr, notifications, disputes, audit

export const qrTokens = pgTable(
  "qr_tokens",
  {
    id: id(),
    tokenHash: text("token_hash").notNull().unique(),
    kind: text("kind").notNull(), // "customer"
    accountId: uuid("account_id").notNull().references(() => customerAccounts.id),
    shopId: uuid("shop_id").notNull().references(() => shops.id),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    /** Single use: set when a merchant resolves it; a second scan is refused. */
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("qr_account_idx").on(t.accountId)],
);

/** Outbox. Rows are created in the same DB transaction as the business event;
 * a worker (Phase 4) delivers them. Failure never rolls back the event. */
export const notifications = pgTable(
  "notifications",
  {
    id: id(),
    shopId: uuid("shop_id").references(() => shops.id),
    recipientPhone: text("recipient_phone").notNull(),
    channel: notificationChannelEnum("channel").notNull().default("sms"),
    template: text("template").notNull(),
    /** Version of src/notifications/templates used to render it. */
    templateVersion: integer("template_version").notNull().default(1),
    locale: localeEnum("locale").notNull().default("fr"),
    payload: jsonb("payload").notNull(),
    status: notificationStatusEnum("status").notNull().default("queued"),
    attempts: integer("attempts").notNull().default(0),
    providerReference: text("provider_reference"),
    lastError: text("last_error"),
    /** The domain event that produced it (one message per event, at most). */
    eventId: uuid("event_id"),
    accountId: uuid("account_id"),
    transactionId: uuid("transaction_id"),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: createdAt(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
  },
  (t) => [
    index("notifications_shop_created_idx").on(t.shopId, t.createdAt),
    index("notifications_status_idx").on(t.status, t.nextAttemptAt),
    uniqueIndex("notifications_event_uq").on(t.eventId),
    index("notifications_tx_idx").on(t.transactionId),
    index("notifications_provider_ref_idx").on(t.providerReference),
  ],
);

/** Development-only message sink (OTP codes, SMS previews). Never read in production. */
export const devOutbox = pgTable("dev_outbox", {
  id: id(),
  recipientPhone: text("recipient_phone").notNull(),
  body: text("body").notNull(),
  createdAt: createdAt(),
});

export const disputes = pgTable("disputes", {
  id: id(),
  shopId: uuid("shop_id").notNull().references(() => shops.id),
  accountId: uuid("account_id").notNull().references(() => customerAccounts.id),
  transactionId: uuid("transaction_id").notNull().references(() => ledgerTransactions.id),
  openedBy: uuid("opened_by").notNull().references(() => users.id),
  reason: text("reason").notNull(),
  comment: text("comment"),
  status: disputeStatusEnum("status").notNull().default("open"),
  resolution: text("resolution"),
  createdAt: createdAt(),
});

/**
 * Domain event log, written in the same DB transaction as the change it
 * describes (outbox pattern). Notifications, receipts, analytics and future
 * integrations consume it; nothing in the financial engine waits for them.
 */
export const domainEvents = pgTable(
  "domain_events",
  {
    id: id(),
    shopId: uuid("shop_id").notNull().references(() => shops.id),
    type: text("type").notNull(),
    aggregateType: text("aggregate_type").notNull(),
    aggregateId: uuid("aggregate_id").notNull(),
    payload: jsonb("payload").notNull(),
    /** Payload schema version (Phase 16 §28). */
    version: smallint("version").notNull().default(1),
    /** Request that produced the event (request id) and its W3C trace id. */
    correlationId: text("correlation_id"),
    traceId: text("trace_id"),
    /** Failed dispatch attempts; at MAX_DISPATCH_ATTEMPTS the event is a dead letter (published_at stays null). */
    dispatchAttempts: integer("dispatch_attempts").notNull().default(0),
    dispatchError: text("dispatch_error"),
    createdAt: createdAt(),
    publishedAt: timestamp("published_at", { withTimezone: true }),
  },
  (t) => [
    index("events_unpublished_idx").on(t.publishedAt, t.createdAt),
    index("events_aggregate_idx").on(t.aggregateId),
    // Phase 16: the dispatcher's queue scan (measured 26 ms sort over a 25k backlog without it).
    index("events_dispatch_queue_idx").on(t.createdAt).where(sql`published_at is null`),
  ],
);

/**
 * Product analytics (Phase 4 §52). Privacy by construction: an allow-listed
 * event name, the shop, a role and a few numeric/enumerated properties. Never
 * a phone, a name, an amount, an OTP or a free-text field. Not an audit log:
 * audit_logs stays the record of who did what.
 */
export const productEvents = pgTable(
  "product_events",
  {
    id: id(),
    name: text("name").notNull(),
    shopId: uuid("shop_id"),
    role: text("role"),
    props: jsonb("props").notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [index("product_events_name_created_idx").on(t.name, t.createdAt), index("product_events_shop_created_idx").on(t.shopId, t.createdAt)],
);

/**
 * Shareable receipt links (Phase 5 §42): a random token (only its hash is
 * stored), 7-day expiry, revocable, access counted. The URL carries no data.
 */
export const receiptLinks = pgTable(
  "receipt_links",
  {
    id: id(),
    tokenHash: text("token_hash").notNull().unique(),
    transactionId: uuid("transaction_id").notNull().references(() => ledgerTransactions.id),
    shopId: uuid("shop_id").notNull().references(() => shops.id),
    createdBy: uuid("created_by").notNull().references(() => users.id),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    accessCount: integer("access_count").notNull().default(0),
    lastAccessedAt: timestamp("last_accessed_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("receipt_links_tx_idx").on(t.transactionId)],
);

/** Push notification devices (Phase 5 §39). Provider not configured yet. */
export const pushDevices = pgTable(
  "push_devices",
  {
    id: id(),
    userId: uuid("user_id").notNull().references(() => users.id),
    platform: text("platform").notNull(), // web | android | ios
    token: text("token").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    status: text("status").notNull().default("active"), // active | revoked
    lastActiveAt: timestamp("last_active_at", { withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("push_devices_user_idx").on(t.userId, t.status)],
);

/** One delivery attempt of a notification on one channel (NotificationDelivery). */
export const notificationAttempts = pgTable(
  "notification_attempts",
  {
    id: id(),
    notificationId: uuid("notification_id").notNull().references(() => notifications.id),
    attemptNo: integer("attempt_no").notNull(),
    channel: notificationChannelEnum("channel").notNull(),
    provider: text("provider").notNull(),
    status: text("status").notNull(), // sent | failed
    providerReference: text("provider_reference"),
    error: text("error"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true }).notNull(),
  },
  (t) => [uniqueIndex("notification_attempts_no_uq").on(t.notificationId, t.attemptNo)],
);

/**
 * DEVELOPMENT/TEST ONLY: the state of the KREDI sandbox payment provider,
 * which stands in for a real provider's own system (see
 * src/integrations/payments/sandbox.ts). KREDI code never reads this table
 * except through the sandbox adapter, exactly as it would call a provider API.
 * The adapter refuses to run when NODE_ENV=production.
 */
export const sandboxProviderPayments = pgTable("sandbox_provider_payments", {
  id: id(),
  reference: text("reference").notNull().unique(),
  idempotencyKey: text("idempotency_key").notNull().unique(),
  amountMinor: money("amount_minor").notNull(),
  currency: text("currency").notNull(),
  status: text("status").notNull().default("pending"), // pending | succeeded | failed | cancelled | refunded
  refundedMinor: money("refunded_minor").notNull().default(0),
  refundIdempotencyKey: text("refund_idempotency_key"),
  refundReference: text("refund_reference"),
  refundedAt: timestamp("refunded_at", { withTimezone: true }),
  returnUrl: text("return_url").notNull(),
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** One reconciliation pass (admin diagnostic). Findings are never auto-repaired. */
export const reconciliationRuns = pgTable("reconciliation_runs", {
  id: id(),
  scope: text("scope").notNull(), // "all" or a shop id
  startedBy: uuid("started_by").notNull().references(() => users.id),
  accountsChecked: integer("accounts_checked").notNull(),
  mismatches: integer("mismatches").notNull(),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
  finishedAt: timestamp("finished_at", { withTimezone: true }).notNull(),
});

export const reconciliationFindings = pgTable(
  "reconciliation_findings",
  {
    id: id(),
    runId: uuid("run_id").notNull().references(() => reconciliationRuns.id),
    shopId: uuid("shop_id").notNull(),
    accountId: uuid("account_id").notNull(),
    result: reconciliationResultEnum("result").notNull(),
    storedBalanceMinor: money("stored_balance_minor").notNull(),
    ledgerBalanceMinor: money("ledger_balance_minor").notNull(),
    /** first account_seq whose balance_after does not follow from the previous row, if any */
    chainBreakSeq: bigint("chain_break_seq", { mode: "number" }),
    detail: text("detail"),
    createdAt: createdAt(),
  },
  (t) => [index("recon_findings_run_idx").on(t.runId, t.result)],
);

export const auditLogs = pgTable(
  "audit_logs",
  {
    id: id(),
    shopId: uuid("shop_id"),
    actorUserId: uuid("actor_user_id"),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id"),
    requestId: text("request_id"),
    metadata: jsonb("metadata").notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [
    index("audit_shop_created_idx").on(t.shopId, t.createdAt),
    index("audit_action_idx").on(t.action),
    index("audit_created_idx").on(t.createdAt, t.id),
    index("audit_actor_created_idx").on(t.actorUserId, t.createdAt),
    index("audit_entity_idx").on(t.entityId),
    index("audit_request_idx").on(t.requestId),
    // Phase 16: reference / operation lookups (admin) without a sequential scan of the whole log.
    index("audit_meta_reference_idx").on(sql`(${t.metadata} ->> 'reference')`),
    index("audit_meta_original_reference_idx").on(sql`(${t.metadata} ->> 'originalReference')`),
    index("audit_shop_meta_operation_idx").on(t.shopId, sql`(${t.metadata} ->> 'operationId')`),
  ],
);

/** Rate limiting buckets (OTP requests, verification attempts, reminders). */
export const rateLimits = pgTable(
  "rate_limits",
  {
    id: id(),
    bucket: text("bucket").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("rate_limits_bucket_created_idx").on(t.bucket, t.createdAt)],
);

/**
 * Phase 6. One installation of the app for one user in one shop. The id is a
 * random per-install value generated on the device (never hardware data).
 * Holds what the device last reported about its own queue so operations can
 * see stuck devices; never a balance.
 */
export const syncDevices = pgTable(
  "sync_devices",
  {
    id: id(),
    deviceId: text("device_id").notNull(),
    shopId: uuid("shop_id").notNull().references(() => shops.id),
    userId: uuid("user_id").notNull().references(() => users.id),
    appVersion: text("app_version"),
    protocolVersion: integer("protocol_version").notNull(),
    localSchemaVersion: integer("local_schema_version"),
    /** Operations still waiting on the device after the last request (reported by the device). */
    queueSize: integer("queue_size").notNull().default(0),
    oldestPendingAt: timestamp("oldest_pending_at", { withTimezone: true }),
    syncRequests: integer("sync_requests").notNull().default(0),
    firstSeenAt: createdAt(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    lastSyncAt: timestamp("last_sync_at", { withTimezone: true }),
    /** Phase 13: a revoked device can no longer sync for this user in this shop (its queue stays on the device). */
    status: text("status").notNull().default("active").$type<"active" | "revoked">(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("sync_devices_device_user_shop_uq").on(t.deviceId, t.userId, t.shopId),
    index("sync_devices_shop_idx").on(t.shopId, t.lastSeenAt),
  ],
);

/**
 * Phase 6. Server-side record of every offline operation received, keyed by
 * the client operation id (the idempotency key). Not a ledger: the money is
 * only ever in ledger_transactions. Used to answer retries, detect a reused
 * key with another payload, and give operations visibility.
 */
export const syncOperations = pgTable(
  "sync_operations",
  {
    id: id(),
    shopId: uuid("shop_id").notNull().references(() => shops.id),
    userId: uuid("user_id").notNull().references(() => users.id),
    deviceId: text("device_id"),
    operationId: text("operation_id").notNull(),
    kind: text("kind").notNull(), // createCustomer | credit | payment | cashSale | reversal
    payloadHash: text("payload_hash").notNull(),
    status: text("status").notNull(), // applied | rejected
    errorCode: text("error_code"),
    /** Server ids produced by the operation: accountId, transactionId, reference. */
    result: jsonb("result").$type<{ accountId?: string; transactionId?: string; reference?: string; cashSaleId?: string; saleId?: string }>(),
    protocolVersion: integer("protocol_version").notNull(),
    clientRecordedAt: timestamp("client_recorded_at", { withTimezone: true }),
    firstReceivedAt: createdAt(),
    lastReceivedAt: timestamp("last_received_at", { withTimezone: true }).notNull().defaultNow(),
    /** How many requests carried this operation (1 = never retried). */
    receiveCount: integer("receive_count").notNull().default(1),
    /** Applications refused because the key was reused with another payload. */
    mismatchCount: integer("mismatch_count").notNull().default(0),
    /** The operation as received, kept only while it is refused (admin retry, Phase 7 §32). */
    payload: jsonb("payload"),
    adminRetries: integer("admin_retries").notNull().default(0),
  },
  (t) => [
    uniqueIndex("sync_operations_shop_op_uq").on(t.shopId, t.operationId),
    index("sync_operations_received_idx").on(t.lastReceivedAt),
    index("sync_operations_status_idx").on(t.status, t.lastReceivedAt),
    index("sync_operations_device_idx").on(t.deviceId),
    check("sync_operations_status_chk", sql`${t.status} in ('applied', 'rejected')`),
  ],
);

// ---------------------------------------------------------------- administration (Phase 7)

/** Who may administer the platform, with which role. One active role per person. */
export const platformAdmins = pgTable(
  "platform_admins",
  {
    id: id(),
    userId: uuid("user_id").notNull().references(() => users.id),
    role: adminRoleEnum("role").notNull(),
    status: text("status").notNull().default("active"), // active | revoked
    reason: text("reason"),
    grantedBy: uuid("granted_by").references(() => users.id),
    grantedAt: timestamp("granted_at", { withTimezone: true }).notNull().defaultNow(),
    revokedBy: uuid("revoked_by").references(() => users.id),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("platform_admins_active_user_uq").on(t.userId).where(sql`status = 'active'`),
    check("platform_admins_status_chk", sql`${t.status} in ('active', 'revoked')`),
  ],
);

/**
 * High-risk admin actions that need a second person (Phase 7 §23). Today:
 * financial corrections. The request and the decision are different people.
 */
export const adminApprovals = pgTable(
  "admin_approvals",
  {
    id: id(),
    kind: text("kind").notNull(), // transaction_correction
    status: text("status").notNull().default("pending"), // pending | executing | executed | rejected | cancelled | expired | failed
    shopId: uuid("shop_id").references(() => shops.id),
    targetId: uuid("target_id").notNull(),
    payload: jsonb("payload").notNull(),
    reason: text("reason").notNull(),
    requestedBy: uuid("requested_by").notNull().references(() => users.id),
    requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    decidedBy: uuid("decided_by").references(() => users.id),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    decisionNote: text("decision_note"),
    result: jsonb("result"),
  },
  (t) => [
    index("admin_approvals_status_idx").on(t.status, t.requestedAt),
    uniqueIndex("admin_approvals_pending_target_uq").on(t.kind, t.targetId).where(sql`status = 'pending'`),
    check("admin_approvals_status_chk", sql`${t.status} in ('pending', 'executing', 'executed', 'rejected', 'cancelled', 'expired', 'failed')`),
    check("admin_approvals_two_people", sql`${t.decidedBy} is null or ${t.decidedBy} <> ${t.requestedBy}`),
  ],
);

export const supportCases = pgTable(
  "support_cases",
  {
    id: id(),
    reference: text("reference").notNull().unique(), // CS-XXXXXX
    subject: text("subject").notNull(),
    category: supportCategoryEnum("category").notNull(),
    priority: supportPriorityEnum("priority").notNull().default("normal"),
    status: supportStatusEnum("status").notNull().default("open"),
    merchantId: uuid("merchant_id").references(() => merchants.id),
    shopId: uuid("shop_id").references(() => shops.id),
    accountId: uuid("account_id").references(() => customerAccounts.id),
    transactionId: uuid("transaction_id").references(() => ledgerTransactions.id),
    paymentId: uuid("payment_id").references(() => payments.id),
    notificationId: uuid("notification_id").references(() => notifications.id),
    syncOperationId: uuid("sync_operation_id").references(() => syncOperations.id),
    assignedTo: uuid("assigned_to").references(() => users.id),
    createdBy: uuid("created_by").notNull().references(() => users.id),
    resolution: text("resolution"),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    closedAt: timestamp("closed_at", { withTimezone: true }),
  },
  (t) => [
    index("support_cases_status_idx").on(t.status, t.priority, t.updatedAt),
    index("support_cases_assignee_idx").on(t.assignedTo, t.status),
    index("support_cases_merchant_idx").on(t.merchantId),
  ],
);

/** Append-only case timeline (database trigger refuses UPDATE/DELETE). */
export const supportCaseEvents = pgTable(
  "support_case_events",
  {
    id: id(),
    caseId: uuid("case_id").notNull().references(() => supportCases.id),
    kind: text("kind").notNull(), // created | assigned | note | status_changed | priority_changed | resolved
    actorUserId: uuid("actor_user_id").notNull().references(() => users.id),
    body: text("body"),
    fromValue: text("from_value"),
    toValue: text("to_value"),
    createdAt: createdAt(),
  },
  (t) => [index("support_case_events_case_idx").on(t.caseId, t.createdAt)],
);

export const incidents = pgTable(
  "incidents",
  {
    id: id(),
    reference: text("reference").notNull().unique(), // INC-XXXXXX
    title: text("title").notNull(),
    severity: incidentSeverityEnum("severity").notNull(),
    status: incidentStatusEnum("status").notNull().default("investigating"),
    service: platformServiceEnum("service").notNull(),
    impact: text("impact").notNull(),
    resolution: text("resolution"),
    ownerId: uuid("owner_id").references(() => users.id),
    createdBy: uuid("created_by").notNull().references(() => users.id),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("incidents_status_idx").on(t.status, t.severity)],
);

export const incidentEvents = pgTable(
  "incident_events",
  {
    id: id(),
    incidentId: uuid("incident_id").notNull().references(() => incidents.id),
    kind: text("kind").notNull(), // created | update | status_changed | resolved
    actorUserId: uuid("actor_user_id").notNull().references(() => users.id),
    body: text("body"),
    fromValue: text("from_value"),
    toValue: text("to_value"),
    createdAt: createdAt(),
  },
  (t) => [index("incident_events_incident_idx").on(t.incidentId, t.createdAt)],
);

/**
 * Feature flag state (Phase 7 §50). The flags themselves (name, description,
 * default, scope) are declared in code (src/server/admin/flags.ts); this table
 * only stores decisions that differ from the default, globally or per shop.
 */
export const featureFlagStates = pgTable(
  "feature_flag_states",
  {
    id: id(),
    flag: text("flag").notNull(),
    /** null = platform-wide */
    shopId: uuid("shop_id").references(() => shops.id),
    enabled: boolean("enabled").notNull(),
    reason: text("reason").notNull(),
    updatedBy: uuid("updated_by").notNull().references(() => users.id),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("feature_flag_states_uq").on(t.flag, sql`coalesce(${t.shopId}, '00000000-0000-0000-0000-000000000000'::uuid)`)],
);

/** Non-secret platform settings (Phase 7 §49), validated against a registry in code. */
export const platformSettings = pgTable("platform_settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedBy: uuid("updated_by").notNull().references(() => users.id),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Report exports (Phase 7 §41–43): requested → processing → ready → downloaded; expire after 24 h. */
export const exportJobs = pgTable(
  "export_jobs",
  {
    id: id(),
    kind: text("kind").notNull(),
    filters: jsonb("filters").notNull(),
    status: text("status").notNull().default("requested"), // requested | processing | ready | failed | expired
    includesPersonalData: boolean("includes_personal_data").notNull().default(false),
    requestedBy: uuid("requested_by").notNull().references(() => users.id),
    rowCount: integer("row_count"),
    content: text("content"),
    error: text("error"),
    createdAt: createdAt(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    downloads: integer("downloads").notNull().default(0),
  },
  (t) => [index("export_jobs_requester_idx").on(t.requestedBy, t.createdAt), index("export_jobs_status_idx").on(t.status, t.createdAt)],
);

/**
 * Controlled pilot cohorts (Phase 9 §5). Groups merchants and shops into
 * cohorts with specific rollout percentages, environment, feature sets,
 * and support ownership.
 */
export const pilotCohorts = pgTable("pilot_cohorts", {
  id: id(),
  name: text("name").notNull(),
  code: text("code").notNull().unique(),
  status: cohortStatusEnum("status").notNull().default("invited"),
  environment: text("environment").notNull().default("pilot"), // development | staging | pilot | production
  startDate: timestamp("start_date", { withTimezone: true }),
  endDate: timestamp("end_date", { withTimezone: true }),
  rolloutPercentage: integer("rollout_percentage").notNull().default(100),
  enabledFeatures: jsonb("enabled_features").notNull().default([]),
  assignedSupportOwner: uuid("assigned_support_owner").references(() => users.id),
  notes: text("notes"),
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const pilotCohortMemberships = pgTable(
  "pilot_cohort_memberships",
  {
    id: id(),
    cohortId: uuid("cohort_id").notNull().references(() => pilotCohorts.id, { onDelete: "cascade" }),
    merchantId: uuid("merchant_id").notNull().references(() => merchants.id, { onDelete: "cascade" }),
    shopId: uuid("shop_id").notNull().references(() => shops.id, { onDelete: "cascade" }),
    status: text("status").notNull().default("active"), // invited | active | paused | exited
    addedBy: uuid("added_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("pilot_cohort_memberships_uq").on(t.cohortId, t.shopId),
    index("pilot_cohort_memberships_shop_idx").on(t.shopId),
  ],
);

/**
 * Pilot feedback & diagnostic reports (Phase 9 §18, §22).
 * Captures usability ratings and safe diagnostic metadata (never passwords/OTPs/tokens).
 */
export const pilotFeedback = pgTable(
  "pilot_feedback",
  {
    id: id(),
    merchantId: uuid("merchant_id").references(() => merchants.id, { onDelete: "set null" }),
    shopId: uuid("shop_id").references(() => shops.id, { onDelete: "set null" }),
    submittedBy: uuid("submitted_by").notNull().references(() => users.id),
    category: text("category").notNull(), // onboarding | credit | payment | balance_trust | offline | qr | general
    satisfactionScore: integer("satisfaction_score"), // 1-5
    easeRating: integer("ease_rating"), // 1-5
    balanceTrustScore: integer("balance_trust_score"), // 1-5
    painPoint: text("pain_point"),
    suggestedImprovement: text("suggested_improvement"),
    diagnosticMetadata: jsonb("diagnostic_metadata"), // safe diagnostic info (appVersion, platform, network, etc.)
    status: text("status").notNull().default("new"), // new | reviewed | triaged | actioned
    createdAt: createdAt(),
  },
  (t) => [
    index("pilot_feedback_shop_idx").on(t.shopId),
    index("pilot_feedback_status_idx").on(t.status, t.createdAt),
  ],
);

// ─────────────────────────────────────────────────────────────────────────────
// Phase 11: Growth Engine, CRM, Referrals, Retention & Business Intelligence
// ─────────────────────────────────────────────────────────────────────────────

export const merchantLifecycleStatusEnum = pgEnum("merchant_lifecycle_status", [
  "lead",
  "invited",
  "registered",
  "onboarding",
  "activated",
  "active",
  "at_risk",
  "dormant",
  "churned",
  "reactivated",
]);

export const customerLifecycleStatusEnum = pgEnum("customer_lifecycle_status", [
  "invited",
  "registered",
  "active",
  "credit_active",
  "repaid",
  "inactive",
]);

export const referralStatusEnum = pgEnum("referral_status", [
  "created",
  "clicked",
  "signed_up",
  "activated",
  "qualified",
  "rewarded",
  "rejected",
  "expired",
]);

export const crmTaskStatusEnum = pgEnum("crm_task_status", [
  "open",
  "in_progress",
  "waiting",
  "completed",
  "cancelled",
]);

export const crmTaskPriorityEnum = pgEnum("crm_task_priority", [
  "p0_urgent",
  "p1_high",
  "p2_normal",
  "p3_low",
]);

export const experimentStatusEnum = pgEnum("experiment_status", [
  "draft",
  "running",
  "paused",
  "concluded",
]);

export const subscriptionStatusEnum = pgEnum("subscription_status", [
  "trialing",
  "active",
  "past_due",
  "cancelled",
  "paused",
]);

/**
 * Commercial subscription plans (§10, §32).
 */
export const subscriptionPlans = pgTable("subscription_plans", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  priceMonthlyMinor: integer("price_monthly_minor").notNull().default(0),
  currency: text("currency").notNull().default("MAD"),
  maxActiveCustomers: integer("max_active_customers").notNull().default(50),
  maxStaffMembers: integer("max_staff_members").notNull().default(2),
  /** Phase 13 plan limits (centralised in src/server/org/entitlements.ts). */
  maxShops: integer("max_shops").notNull().default(1),
  maxRegions: integer("max_regions").notNull().default(0),
  features: jsonb("features").notNull().default([]),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: createdAt(),
});

/**
 * Merchant commercial subscriptions.
 */
export const merchantSubscriptions = pgTable(
  "merchant_subscriptions",
  {
    id: id(),
    merchantId: uuid("merchant_id")
      .notNull()
      .references(() => merchants.id, { onDelete: "cascade" }),
    planId: text("plan_id")
      .notNull()
      .references(() => subscriptionPlans.id),
    status: subscriptionStatusEnum("status").notNull().default("trialing"),
    trialStartsAt: timestamp("trial_starts_at", { withTimezone: true }),
    trialEndsAt: timestamp("trial_ends_at", { withTimezone: true }),
    currentPeriodStartsAt: timestamp("current_period_starts_at", { withTimezone: true }),
    currentPeriodEndsAt: timestamp("current_period_ends_at", { withTimezone: true }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    paymentMethod: text("payment_method"),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("merchant_subscriptions_merchant_idx").on(t.merchantId)],
);

/**
 * Merchant CRM profiles & internal health metrics (§7, §8, §9, §10).
 * Accessible exclusively to authorized customer success / support administrators.
 */
export const merchantCrmProfiles = pgTable(
  "merchant_crm_profiles",
  {
    merchantId: uuid("merchant_id")
      .primaryKey()
      .references(() => merchants.id, { onDelete: "cascade" }),
    lifecycleStatus: merchantLifecycleStatusEnum("lifecycle_status").notNull().default("registered"),
    healthScore: integer("health_score").notNull().default(100), // Internal 0-100 score, NOT a credit score
    churnRiskScore: integer("churn_risk_score").notNull().default(0), // 0-100
    churnRiskReason: text("churn_risk_reason"),
    segment: text("segment").notNull().default("new"), // new | activated | highly_active | low_activity | dormant | trial | paid | at_risk | churned | referred | multi_shop
    assignedOwnerId: uuid("assigned_owner_id").references(() => users.id, { onDelete: "set null" }),
    acquisitionSource: text("acquisition_source").notNull().default("organic"),
    acquisitionCampaign: text("acquisition_campaign"),
    acquisitionMedium: text("acquisition_medium"),
    referrerMerchantId: uuid("referrer_merchant_id").references(() => merchants.id, { onDelete: "set null" }),
    region: text("region"),
    city: text("city"),
    notes: text("notes"),
    lastActivityAt: timestamp("last_activity_at", { withTimezone: true }),
    activatedAt: timestamp("activated_at", { withTimezone: true }),
    churnedAt: timestamp("churned_at", { withTimezone: true }),
    reactivatedAt: timestamp("reactivated_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("merchant_crm_lifecycle_idx").on(t.lifecycleStatus),
    index("merchant_crm_segment_idx").on(t.segment),
    index("merchant_crm_health_idx").on(t.healthScore),
  ],
);

/**
 * Customer success tasks (§40).
 */
export const crmTasks = pgTable(
  "crm_tasks",
  {
    id: id(),
    merchantId: uuid("merchant_id")
      .notNull()
      .references(() => merchants.id, { onDelete: "cascade" }),
    assignedTo: uuid("assigned_to").references(() => users.id, { onDelete: "set null" }),
    title: text("title").notNull(),
    description: text("description"),
    priority: crmTaskPriorityEnum("priority").notNull().default("p2_normal"),
    status: crmTaskStatusEnum("status").notNull().default("open"),
    dueAt: timestamp("due_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("crm_tasks_merchant_idx").on(t.merchantId),
    index("crm_tasks_status_idx").on(t.status),
  ],
);

/**
 * Merchant referral codes & stats (§16, §17, §18).
 */
export const merchantReferralCodes = pgTable("merchant_referral_codes", {
  id: id(),
  merchantId: uuid("merchant_id")
    .notNull()
    .unique()
    .references(() => merchants.id, { onDelete: "cascade" }),
  code: text("code").notNull().unique(),
  qrToken: text("qr_token").notNull().unique(),
  totalReferralsCount: integer("total_referrals_count").notNull().default(0),
  qualifiedReferralsCount: integer("qualified_referrals_count").notNull().default(0),
  rewardedCount: integer("rewarded_count").notNull().default(0),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: createdAt(),
});

/**
 * Individual merchant referral attributions (§16, §17, §18).
 */
export const merchantReferrals = pgTable(
  "merchant_referrals",
  {
    id: id(),
    referrerMerchantId: uuid("referrer_merchant_id")
      .notNull()
      .references(() => merchants.id, { onDelete: "cascade" }),
    referralCode: text("referral_code").notNull(),
    referredMerchantId: uuid("referred_merchant_id").references(() => merchants.id, { onDelete: "set null" }),
    referredPhone: text("referred_phone"),
    channel: text("channel").notNull().default("link"), // whatsapp | sms | link | qr
    status: referralStatusEnum("status").notNull().default("created"),
    deviceFingerprint: text("device_fingerprint"),
    ipSubnet: text("ip_subnet"),
    rejectionReason: text("rejection_reason"),
    qualifiedAt: timestamp("qualified_at", { withTimezone: true }),
    rewardedAt: timestamp("rewarded_at", { withTimezone: true }),
    rewardType: text("reward_type"),
    rewardDetails: jsonb("reward_details").default({}),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("merchant_referrals_referrer_idx").on(t.referrerMerchantId),
    index("merchant_referrals_referred_idx").on(t.referredMerchantId),
    index("merchant_referrals_status_idx").on(t.status),
  ],
);

/**
 * Campaign attribution (§14, §15).
 */
export const campaignAttributions = pgTable(
  "campaign_attributions",
  {
    id: id(),
    campaignName: text("campaign_name").notNull(),
    source: text("source").notNull(), // direct | referral | social_media | partner | event | campaign | qr_campaign | sales_team | organic
    medium: text("medium"),
    landingPage: text("landing_page"),
    visitorSessionId: text("visitor_session_id"),
    merchantId: uuid("merchant_id").references(() => merchants.id, { onDelete: "set null" }),
    convertedAt: timestamp("converted_at", { withTimezone: true }),
    activatedAt: timestamp("activated_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    index("campaign_attributions_campaign_idx").on(t.campaignName),
    index("campaign_attributions_merchant_idx").on(t.merchantId),
  ],
);

/**
 * Marketing consent (§37) - Separate from mandatory service notifications.
 */
export const marketingConsents = pgTable(
  "marketing_consents",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    channel: text("channel").notNull(), // sms | whatsapp | email | push
    consentType: text("consent_type").notNull(), // marketing_announcements | product_tips | promotional_offers
    isOptedIn: boolean("is_opted_in").notNull().default(false),
    optedInAt: timestamp("opted_in_at", { withTimezone: true }),
    optedOutAt: timestamp("opted_out_at", { withTimezone: true }),
    source: text("source").notNull().default("user_settings"),
    ipAddress: text("ip_address"),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("marketing_consents_user_channel_type_uq").on(t.userId, t.channel, t.consentType),
  ],
);

/**
 * In-app announcements (§28).
 */
export const inAppAnnouncements = pgTable(
  "in_app_announcements",
  {
    id: id(),
    title: text("title").notNull(),
    message: text("message").notNull(),
    locale: text("locale").notNull().default("all"), // all | ar | fr | en
    targetAudience: jsonb("target_audience").notNull().default({}),
    severity: text("severity").notNull().default("info"), // info | tip | feature | warning
    ctaText: text("cta_text"),
    ctaUrl: text("cta_url"),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull().defaultNow(),
    endsAt: timestamp("ends_at", { withTimezone: true }),
    isActive: boolean("is_active").notNull().default(true),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    index("in_app_announcements_active_idx").on(t.isActive, t.startsAt, t.endsAt),
  ],
);

export const announcementReads = pgTable(
  "announcement_reads",
  {
    id: id(),
    announcementId: uuid("announcement_id")
      .notNull()
      .references(() => inAppAnnouncements.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    readAt: timestamp("read_at", { withTimezone: true }).notNull().defaultNow(),
    dismissedAt: timestamp("dismissed_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("announcement_reads_uq").on(t.announcementId, t.userId),
  ],
);

/**
 * Product experiments & A/B testing (§30, §31).
 * Invariant: Never alters financial calculations, ledger rules, or tenant isolation.
 */
export const productExperiments = pgTable("product_experiments", {
  id: id(),
  key: text("key").notNull().unique(),
  name: text("name").notNull(),
  description: text("description"),
  variants: jsonb("variants").notNull().default([
    { key: "control", weight: 50 },
    { key: "variant_b", weight: 50 },
  ]),
  targetAudience: jsonb("target_audience").notNull().default({}),
  status: experimentStatusEnum("status").notNull().default("draft"),
  winnerVariant: text("winner_variant"),
  startsAt: timestamp("starts_at", { withTimezone: true }),
  endsAt: timestamp("ends_at", { withTimezone: true }),
  createdAt: createdAt(),
});

export const experimentAllocations = pgTable(
  "experiment_allocations",
  {
    id: id(),
    experimentKey: text("experiment_key").notNull(),
    entityType: text("entity_type").notNull(), // merchant | shop | user
    entityId: text("entity_id").notNull(),
    assignedVariant: text("assigned_variant").notNull(),
    allocatedAt: timestamp("allocated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("experiment_allocations_uq").on(t.experimentKey, t.entityType, t.entityId),
  ],
);


// ---------------------------------------------------------------- Phase 12 intelligence

/** Anomaly review records (Phase 12 §12–§15, §55–§56). Observational only:
 * creating or reviewing one never changes money, accounts or access. */
export const intelligenceAnomalies = pgTable(
  "intelligence_anomalies",
  {
    id: id(),
    category: text("category").notNull(), // transaction | security | operations | payments | reconciliation
    rule: text("rule").notNull(),
    severity: text("severity").notNull().$type<"informational" | "low" | "medium" | "high" | "critical">(),
    status: text("status").notNull().default("open").$type<"open" | "confirmed" | "dismissed" | "false_positive" | "escalated" | "resolved">(),
    shopId: uuid("shop_id").references(() => shops.id),
    subjectType: text("subject_type"),
    subjectId: text("subject_id"),
    dedupeKey: text("dedupe_key").notNull(),
    what: text("what").notNull(),
    why: text("why").notNull(),
    evidence: jsonb("evidence").notNull().default({}),
    nextStep: text("next_step").notNull(),
    detectorVersion: text("detector_version").notNull(),
    reviewedBy: uuid("reviewed_by"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    reviewNote: text("review_note"),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("intelligence_anomalies_dedupe_uq").on(t.dedupeKey),
    index("intelligence_anomalies_status_idx").on(t.status, t.severity, t.createdAt),
    index("intelligence_anomalies_shop_idx").on(t.shopId),
  ],
);

/** Per-shop reminder policy (Phase 12 §9). Bounds are also enforced by a DB check. */
export const reminderPolicies = pgTable("reminder_policies", {
  shopId: uuid("shop_id").primaryKey().references(() => shops.id),
  automationEnabled: boolean("automation_enabled").notNull().default(false),
  cooldownHours: integer("cooldown_hours").notNull().default(72),
  maxPer30Days: integer("max_per_30_days").notNull().default(3),
  quietStartHour: integer("quiet_start_hour").notNull().default(21),
  quietEndHour: integer("quiet_end_hour").notNull().default(9),
  minDaysSinceLastPayment: integer("min_days_since_last_payment").notNull().default(7),
  updatedBy: uuid("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** AI usage + audit (Phase 12 §36, §41). Never stores prompt or answer text. */
export const aiUsageEvents = pgTable(
  "ai_usage_events",
  {
    id: id(),
    shopId: uuid("shop_id"),
    userId: uuid("user_id"),
    feature: text("feature").notNull(),
    intent: text("intent"),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    status: text("status").notNull(),
    policyDecision: text("policy_decision").notNull(),
    toolsRequested: jsonb("tools_requested").notNull().default([]),
    toolsExecuted: jsonb("tools_executed").notNull().default([]),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    latencyMs: integer("latency_ms").notNull().default(0),
    costMicros: integer("cost_micros").notNull().default(0),
    /** Phase 18: version of the classifier prompt used (null when the rules answered alone). */
    promptVersion: text("prompt_version"),
    createdAt: createdAt(),
  },
  (t) => [index("ai_usage_shop_created_idx").on(t.shopId, t.createdAt), index("ai_usage_created_idx").on(t.createdAt)],
);

// ---------------------------------------------------------------- intelligence registry and predictions (Phase 18)

/**
 * Deployment state of each registered model (the registry itself is code:
 * src/server/intelligence/registry.ts). active_version is what users see;
 * shadow_version runs alongside and is only recorded. Changes are audited in
 * model_deployment_events (append-only).
 */
export const modelDeployments = pgTable("model_deployments", {
  modelId: text("model_id").primaryKey(),
  activeVersion: text("active_version"),
  shadowVersion: text("shadow_version"),
  updatedBy: uuid("updated_by").references(() => users.id),
  reason: text("reason").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const modelDeploymentEvents = pgTable(
  "model_deployment_events",
  {
    id: id(),
    modelId: text("model_id").notNull(),
    fromActive: text("from_active"),
    toActive: text("to_active"),
    fromShadow: text("from_shadow"),
    toShadow: text("to_shadow"),
    action: text("action").notNull().$type<"deploy" | "shadow" | "rollback" | "retire">(),
    actorId: uuid("actor_id").references(() => users.id),
    reason: text("reason").notNull(),
    requestId: text("request_id"),
    createdAt: createdAt(),
  },
  (t) => [index("model_deployment_events_model_idx").on(t.modelId, t.createdAt)],
);

/**
 * What a model said about a subject, from which inputs, as of when (PREDICTED
 * data). Never read as financial truth. Immutable except the outcome, which is
 * filled in once the horizon has passed (evaluation and drift).
 */
export const intelligencePredictions = pgTable(
  "intelligence_predictions",
  {
    id: id(),
    modelId: text("model_id").notNull(),
    modelVersion: text("model_version").notNull(),
    mode: text("mode").notNull().$type<"active" | "shadow">(),
    subjectType: text("subject_type").notNull().$type<"shop" | "customer_account">(),
    subjectId: uuid("subject_id").notNull(),
    shopId: uuid("shop_id").notNull().references(() => shops.id),
    output: jsonb("output").notNull().$type<Record<string, unknown>>(),
    features: jsonb("features").notNull().default({}).$type<Record<string, unknown>>(),
    featureVersions: jsonb("feature_versions").notNull().default([]).$type<string[]>(),
    quality: jsonb("quality").notNull().default({}).$type<Record<string, unknown>>(),
    dataThrough: timestamp("data_through", { withTimezone: true }).notNull(),
    horizonAt: timestamp("horizon_at", { withTimezone: true }),
    outcome: jsonb("outcome").$type<Record<string, unknown>>(),
    outcomeAt: timestamp("outcome_at", { withTimezone: true }),
    generatedAt: timestamp("generated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("intelligence_predictions_uq").on(t.modelId, t.modelVersion, t.subjectType, t.subjectId, t.dataThrough),
    index("intelligence_predictions_shop_idx").on(t.shopId, t.modelId, t.dataThrough),
    index("intelligence_predictions_model_idx").on(t.modelId, t.modelVersion, t.dataThrough),
  ],
);

/** Feedback on intelligence (stored apart from the records it is about; used for evaluation only). */
export const intelligenceFeedback = pgTable(
  "intelligence_feedback",
  {
    id: id(),
    subjectType: text("subject_type").notNull().$type<"prediction" | "insight" | "assistant" | "reconciliation_suggestion">(),
    subjectId: text("subject_id").notNull(),
    verdict: text("verdict").notNull().$type<"correct" | "incorrect" | "not_useful" | "false_positive" | "missing_context">(),
    note: text("note"),
    modelId: text("model_id"),
    modelVersion: text("model_version"),
    userId: uuid("user_id").notNull().references(() => users.id),
    shopId: uuid("shop_id").references(() => shops.id),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("intelligence_feedback_once_uq").on(t.subjectType, t.subjectId, t.userId), index("intelligence_feedback_model_idx").on(t.modelId, t.modelVersion)],
);

// ---------------------------------------------------------------- network (Phase 19)

export const networkMemberships = pgTable(
  "network_memberships",
  {
    id: id(),
    shopId: uuid("shop_id").notNull().references(() => shops.id),
    merchantId: uuid("merchant_id").notNull().references(() => merchants.id),
    status: text("status").notNull().default("active").$type<"invited" | "pending" | "active" | "suspended" | "revoked" | "expired">(),
    scope: jsonb("scope").$type<string[]>().notNull().default([]),
    activatedAt: timestamp("activated_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    reason: text("reason"),
    updatedBy: uuid("updated_by").references(() => users.id),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("network_memberships_shop_uq").on(t.shopId)],
);

/** Opt-in public profile: only these fields can ever be public. */
export const shopPublicProfiles = pgTable(
  "shop_public_profiles",
  {
    shopId: uuid("shop_id").primaryKey().references(() => shops.id),
    slug: text("slug").notNull(),
    displayName: text("display_name").notNull(),
    category: text("category").notNull(),
    city: text("city").notNull(),
    area: text("area"),
    services: jsonb("services").$type<string[]>().notNull().default([]),
    languages: jsonb("languages").$type<string[]>().notNull().default([]),
    openingHours: text("opening_hours"),
    isPublic: boolean("is_public").notNull().default(false),
    indexable: boolean("indexable").notNull().default(false),
    updatedBy: uuid("updated_by").references(() => users.id),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("shop_public_profiles_slug_uq").on(t.slug), index("shop_public_profiles_directory_idx").on(t.isPublic, t.city, t.category)],
);

export const networkInvitations = pgTable(
  "network_invitations",
  {
    id: id(),
    kind: text("kind").notNull().$type<"customer_connect" | "merchant" | "partner" | "organization">(),
    issuerMerchantId: uuid("issuer_merchant_id").references(() => merchants.id),
    issuerShopId: uuid("issuer_shop_id").references(() => shops.id),
    tokenHash: text("token_hash").notNull(),
    scope: jsonb("scope").$type<string[]>().notNull().default([]),
    purpose: text("purpose").notNull(),
    maxUses: integer("max_uses").notNull().default(1),
    uses: integer("uses").notNull().default(0),
    status: text("status").notNull().default("active").$type<"active" | "used" | "revoked" | "expired">(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdBy: uuid("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("network_invitations_token_uq").on(t.tokenHash), index("network_invitations_shop_idx").on(t.issuerShopId, t.createdAt)],
);

export const networkConsents = pgTable(
  "network_consents",
  {
    id: id(),
    customerId: uuid("customer_id").notNull().references(() => customers.id),
    recipientType: text("recipient_type").notNull().$type<"shop" | "partner">(),
    recipientId: uuid("recipient_id").notNull(),
    purpose: text("purpose").notNull(),
    categories: jsonb("categories").$type<string[]>().notNull(),
    status: text("status").notNull().default("granted").$type<"granted" | "revoked" | "expired">(),
    consentVersion: text("consent_version").notNull(),
    source: text("source").notNull(),
    grantedAt: timestamp("granted_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [index("network_consents_recipient_idx").on(t.recipientType, t.recipientId, t.status)],
);

export const networkConsentEvents = pgTable(
  "network_consent_events",
  {
    id: id(),
    consentId: uuid("consent_id").notNull().references(() => networkConsents.id),
    event: text("event").notNull().$type<"granted" | "revoked" | "expired">(),
    actorType: text("actor_type").notNull(),
    actorId: uuid("actor_id"),
    requestId: text("request_id"),
    createdAt: createdAt(),
  },
  (t) => [index("network_consent_events_consent_idx").on(t.consentId, t.createdAt)],
);

export const networkConnections = pgTable(
  "network_connections",
  {
    id: id(),
    customerId: uuid("customer_id").notNull().references(() => customers.id),
    shopId: uuid("shop_id").notNull().references(() => shops.id),
    accountId: uuid("account_id").references(() => customerAccounts.id),
    status: text("status").notNull().$type<"requested" | "pending" | "accepted" | "rejected" | "suspended" | "revoked" | "expired">(),
    initiator: text("initiator").notNull().$type<"customer" | "merchant">(),
    invitationId: uuid("invitation_id").references(() => networkInvitations.id),
    consentId: uuid("consent_id").references(() => networkConsents.id),
    purpose: text("purpose").notNull(),
    scope: jsonb("scope").$type<string[]>().notNull().default([]),
    requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedBy: text("revoked_by"),
    reason: text("reason"),
  },
  (t) => [index("network_connections_shop_idx").on(t.shopId, t.status)],
);

/** Who accessed which shared data, why, under which scope or consent (append-only; no content). */
export const networkAccessLog = pgTable(
  "network_access_log",
  {
    id: id(),
    actorType: text("actor_type").notNull().$type<"user" | "customer" | "partner" | "admin" | "system">(),
    actorId: uuid("actor_id"),
    partnerAppId: uuid("partner_app_id"),
    shopId: uuid("shop_id"),
    customerId: uuid("customer_id"),
    resource: text("resource").notNull(),
    resourceCount: integer("resource_count").notNull().default(1),
    purpose: text("purpose").notNull(),
    scope: text("scope"),
    consentId: uuid("consent_id"),
    requestId: text("request_id"),
    createdAt: createdAt(),
  },
  (t) => [index("network_access_log_shop_idx").on(t.shopId, t.createdAt), index("network_access_log_customer_idx").on(t.customerId, t.createdAt), index("network_access_log_partner_idx").on(t.partnerAppId, t.createdAt)],
);

// ---------------------------------------------------------------- organizations (Phase 13)

/**
 * Organization-level roles. The organization is the existing `merchants`
 * row. Scope: the whole organization, or one region (regional_manager).
 * These roles see aggregates and administer shops and staff; they do not
 * operate a shop's carnet unless they also have a staff membership there.
 */
export const orgRoleEnum = pgEnum("org_role", ["org_owner", "org_admin", "regional_manager", "org_finance"]);

export const organizationMembers = pgTable(
  "organization_members",
  {
    id: id(),
    merchantId: uuid("merchant_id").notNull().references(() => merchants.id),
    userId: uuid("user_id").notNull().references(() => users.id),
    role: orgRoleEnum("role").notNull(),
    /** Required for regional_manager, null otherwise (CHECK + composite FK in migration 0013). */
    regionId: uuid("region_id"),
    status: recordStatusEnum("status").notNull().default("active"),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("org_members_merchant_user_uq").on(t.merchantId, t.userId), index("org_members_user_idx").on(t.userId, t.status)],
);

/** Invitations (Phase 13 §15). The role and scope are fixed by the inviter; the token is stored hashed. */
export const invitations = pgTable(
  "invitations",
  {
    id: id(),
    merchantId: uuid("merchant_id").notNull().references(() => merchants.id),
    /** shop_staff → shopId + shop role; org_member → org role (+ regionId for regional_manager). */
    kind: text("kind").notNull().$type<"shop_staff" | "org_member">(),
    role: text("role").notNull(),
    shopId: uuid("shop_id").references(() => shops.id),
    regionId: uuid("region_id").references(() => regions.id),
    phone: text("phone").notNull(),
    displayName: text("display_name").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    status: text("status").notNull().default("pending").$type<"pending" | "accepted" | "revoked" | "expired">(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    invitedBy: uuid("invited_by").notNull().references(() => users.id),
    acceptedBy: uuid("accepted_by").references(() => users.id),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("invitations_merchant_status_idx").on(t.merchantId, t.status)],
);

// ---------------------------------------------------------------- platform (Phase 14)

export const apiKeyStatusEnum = pgEnum("api_key_status", ["active", "revoked", "expired"]);

export const apiKeys = pgTable(
  "api_keys",
  {
    id: id(),
    merchantId: uuid("merchant_id").notNull().references(() => merchants.id),
    /** A key acts inside exactly one shop (tenant scope); never "the first shop of the merchant". */
    shopId: uuid("shop_id").notNull().references(() => shops.id),
    name: text("name").notNull(),
    keyPrefix: text("key_prefix").notNull(),
    keyHash: text("key_hash").notNull().unique(),
    scopes: jsonb("scopes").$type<string[]>().notNull().default([]),
    status: apiKeyStatusEnum("status").notNull().default("active"),
    createdBy: uuid("created_by").notNull().references(() => users.id),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedBy: uuid("revoked_by").references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index("api_keys_merchant_idx").on(t.merchantId, t.status), index("api_keys_shop_idx").on(t.shopId, t.status)],
);

export const partnerApps = pgTable(
  "partner_apps",
  {
    id: id(),
    name: text("name").notNull(),
    description: text("description"),
    clientId: text("client_id").notNull().unique(),
    clientSecretHash: text("client_secret_hash").notNull(),
    /** Approved scopes (subset of requested; never a write scope). */
    scopes: jsonb("scopes").$type<string[]>().notNull().default([]),
    status: recordStatusEnum("status").notNull().default("active"),
    createdBy: uuid("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    // ---- Phase 19 lifecycle and review (docs/PARTNER_OPERATIONS_RUNBOOK.md)
    lifecycleStatus: text("lifecycle_status").notNull().default("applied").$type<"applied" | "review" | "approved" | "sandbox" | "active" | "suspended" | "revoked">(),
    environment: text("environment").notNull().default("sandbox").$type<"sandbox" | "production">(),
    organizationName: text("organization_name"),
    businessPurpose: text("business_purpose"),
    technicalContact: text("technical_contact"),
    securityContact: text("security_contact"),
    incidentContact: text("incident_contact"),
    dataRequirements: text("data_requirements"),
    retentionDays: integer("retention_days"),
    requestedScopes: jsonb("requested_scopes").$type<string[]>().notNull().default([]),
    securityReview: jsonb("security_review").$type<Record<string, boolean>>().notNull().default({}),
    reviewedBy: uuid("reviewed_by").references(() => users.id),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    statusReason: text("status_reason"),
    secretRotatedAt: timestamp("secret_rotated_at", { withTimezone: true }),
  },
);

export const partnerStatusEvents = pgTable("partner_status_events", {
  id: id(),
  partnerAppId: uuid("partner_app_id").notNull().references(() => partnerApps.id),
  fromStatus: text("from_status"),
  toStatus: text("to_status").notNull(),
  actorId: uuid("actor_id").references(() => users.id),
  reason: text("reason"),
  createdAt: createdAt(),
});

/** A merchant grants one partner access to one shop with explicit scopes (Phase 19). */
export const merchantPartnerInstallations = pgTable(
  "merchant_partner_installations",
  {
    id: id(),
    merchantId: uuid("merchant_id").notNull().references(() => merchants.id),
    partnerAppId: uuid("partner_app_id").notNull().references(() => partnerApps.id),
    status: recordStatusEnum("status").notNull().default("active"),
    installedBy: uuid("installed_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    shopId: uuid("shop_id").references(() => shops.id),
    scopes: jsonb("scopes").$type<string[]>().notNull().default([]),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedBy: uuid("revoked_by").references(() => users.id),
  },
  (t) => [uniqueIndex("merchant_partner_installations_shop_uq").on(t.shopId, t.partnerAppId).where(sql`status = 'active'`)],
);

/** Short-lived partner access tokens (hash only), bound to one installation and its scopes. */
export const partnerAccessTokens = pgTable(
  "partner_access_tokens",
  {
    id: id(),
    partnerAppId: uuid("partner_app_id").notNull().references(() => partnerApps.id),
    installationId: uuid("installation_id").notNull().references(() => merchantPartnerInstallations.id),
    tokenHash: text("token_hash").notNull(),
    scopes: jsonb("scopes").$type<string[]>().notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("partner_access_tokens_hash_uq").on(t.tokenHash), index("partner_access_tokens_installation_idx").on(t.installationId, t.revokedAt)],
);

export const webhookStatusEnum = pgEnum("webhook_status", ["active", "disabled", "failing"]);

export const webhooks = pgTable(
  "webhooks",
  {
    id: id(),
    merchantId: uuid("merchant_id").notNull().references(() => merchants.id),
    /** Events of this shop only are delivered (tenant scope). */
    shopId: uuid("shop_id").notNull().references(() => shops.id),
    partnerAppId: uuid("partner_app_id").references(() => partnerApps.id),
    url: text("url").notNull(),
    /** AES-256-GCM sealed signing secret (encryptAtRest); the plain secret is shown once at creation. */
    secretCiphertext: text("secret_ciphertext").notNull(),
    events: jsonb("events").$type<string[]>().notNull().default([]),
    status: webhookStatusEnum("status").notNull().default("active"),
    /** Consecutive failed attempts; reset on success. Drives the per-endpoint circuit breaker. */
    failureCount: integer("failure_count").notNull().default(0),
    disabledAt: timestamp("disabled_at", { withTimezone: true }),
    createdBy: uuid("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index("webhooks_merchant_idx").on(t.merchantId, t.status), index("webhooks_shop_idx").on(t.shopId, t.status)],
);

/** pending → delivered | dead (dead letter, reviewable, manually retryable). */
export const webhookDeliveryStatusEnum = pgEnum("webhook_delivery_status", ["pending", "delivered", "dead"]);

export const webhookDeliveries = pgTable(
  "webhook_deliveries",
  {
    id: id(),
    webhookId: uuid("webhook_id").notNull().references(() => webhooks.id),
    shopId: uuid("shop_id").notNull().references(() => shops.id),
    eventId: uuid("event_id").notNull().references(() => domainEvents.id),
    eventType: text("event_type").notNull(),
    status: webhookDeliveryStatusEnum("status").notNull().default("pending"),
    requestPayload: jsonb("request_payload").notNull(),
    responseStatus: integer("response_status"),
    lastError: text("last_error"),
    attempts: integer("attempts").notNull().default(0),
    /** Due time; while an attempt is in flight it is the lease expiry (crash → retried after it). */
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
    /** Operator/merchant replay of an earlier delivery: same event id, new delivery id. */
    replayOf: uuid("replay_of"),
    traceId: text("trace_id"),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
  },
  (t) => [
    index("webhook_deliveries_due_idx").on(t.status, t.nextAttemptAt),
    index("webhook_deliveries_webhook_idx").on(t.webhookId, t.createdAt),
    index("webhook_deliveries_shop_idx").on(t.shopId, t.status, t.createdAt),
    uniqueIndex("webhook_deliveries_event_uq").on(t.webhookId, t.eventId).where(sql`replay_of is null`),
  ],
);

// ---------------------------------------------------------------- reliability (Phase 16)

/** Fixed-window rate-limit counters shared by every application instance (resilience/rate-limit.ts). */
export const rateLimitCounters = pgTable(
  "rate_limit_counters",
  {
    bucket: text("bucket").notNull(),
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
    count: integer("count").notNull().default(0),
  },
  (t) => [primaryKey({ name: "rate_limit_counters_pk", columns: [t.bucket, t.windowStart] }), index("rate_limit_counters_window_idx").on(t.windowStart)],
);

/**
 * Every scheduled job run (Phase 16 §21): id, job, status, timings, result,
 * failure reason. Health reads the latest run per job to detect a stopped
 * scheduler; at most one run of a job at a time (advisory lock).
 */
export const jobRuns = pgTable(
  "job_runs",
  {
    id: id(),
    job: text("job").notNull(),
    status: text("status").notNull().default("running"), // running | succeeded | failed | skipped
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    timeoutAt: timestamp("timeout_at", { withTimezone: true }).notNull(),
    result: jsonb("result"),
    error: text("error"),
    traceId: text("trace_id"),
  },
  (t) => [
    index("job_runs_job_started_idx").on(t.job, t.startedAt),
    uniqueIndex("job_runs_running_uq").on(t.job).where(sql`status = 'running'`),
    check("job_runs_status_chk", sql`${t.status} in ('running','succeeded','failed','skipped')`),
  ],
);

/**
 * Data integrity monitoring (Phase 16 §65–§67). One open finding per
 * (check, entity); re-detection updates last_seen_at. Findings are never
 * "fixed" by the platform: a person investigates and resolves them.
 */
export const integrityFindings = pgTable(
  "integrity_findings",
  {
    id: id(),
    reference: text("reference").notNull().unique(), // INT-XXXXXXXX
    check: text("check").notNull(),
    severity: text("severity").notNull(), // critical | high | medium | low
    shopId: uuid("shop_id").references(() => shops.id),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id").notNull(),
    detail: jsonb("detail").notNull().default({}),
    status: text("status").notNull().default("open"), // open | acknowledged | resolved
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    resolvedBy: uuid("resolved_by").references(() => users.id),
    resolution: text("resolution"),
  },
  (t) => [
    uniqueIndex("integrity_findings_open_uq").on(t.check, t.entityId).where(sql`status <> 'resolved'`),
    index("integrity_findings_status_idx").on(t.status, t.severity, t.lastSeenAt),
    check("integrity_findings_severity_chk", sql`${t.severity} in ('critical','high','medium','low')`),
    check("integrity_findings_status_chk", sql`${t.status} in ('open','acknowledged','resolved')`),
  ],
);

// ---------------------------------------------------------------- financial infrastructure (Phase 17)
// Domains (docs/FINANCIAL_SOURCE_OF_TRUTH.md): A credit ledger (ledger_transactions), B platform
// billing (subscriptions), C provider processing (payments, provider_transactions), D settlement
// and clearing (settlement_*, journal_*). Nothing below writes to Domain A.

/** Central idempotency for financial mutations outside the ledger (the ledger keeps its own per-shop operation id). */
export const idempotencyRecords = pgTable(
  "idempotency_records",
  {
    id: id(),
    scope: text("scope").notNull(),
    operation: text("operation").notNull(),
    key: text("key").notNull(),
    actorId: uuid("actor_id").references(() => users.id),
    organizationId: uuid("organization_id").references(() => merchants.id),
    shopId: uuid("shop_id").references(() => shops.id),
    requestHash: text("request_hash").notNull(),
    status: text("status").notNull().default("in_progress"),
    resultReference: text("result_reference"),
    response: jsonb("response"),
    createdAt: createdAt(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("idempotency_records_key_uq").on(t.scope, t.operation, t.key), check("idempotency_records_status_chk", sql`${t.status} in ('in_progress','succeeded','failed')`)],
);

/** Versioned fee rules. Immutable (trigger); a new version closes the previous one. */
export const feeSchedules = pgTable(
  "fee_schedules",
  {
    id: id(),
    feeType: text("fee_type").notNull(),
    provider: text("provider"),
    version: integer("version").notNull(),
    method: text("method").notNull(),
    bps: integer("bps").notNull().default(0),
    fixedMinor: money("fixed_minor").notNull().default(0),
    minMinor: money("min_minor").notNull().default(0),
    maxMinor: money("max_minor"),
    currency: text("currency").notNull().default("MAD"),
    rounding: text("rounding").notNull().default("half_up"),
    taxTreatment: text("tax_treatment").notNull().default("REQUIRES_LEGAL_REVIEW"),
    effectiveFrom: timestamp("effective_from", { withTimezone: true }).notNull(),
    effectiveTo: timestamp("effective_to", { withTimezone: true }),
    note: text("note"),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index("fee_schedules_lookup_idx").on(t.feeType, t.provider, t.effectiveFrom)],
);

export const accountingPeriods = pgTable("accounting_periods", {
  id: id(),
  period: text("period").notNull().unique(), // YYYY-MM (UTC)
  status: text("status").notNull().default("open"), // open | closing | closed
  closingStartedAt: timestamp("closing_started_at", { withTimezone: true }),
  closedAt: timestamp("closed_at", { withTimezone: true }),
  closedBy: uuid("closed_by").references(() => users.id),
  evidence: jsonb("evidence"),
  createdAt: createdAt(),
});

/** Clearing-journal accounts. Merchant-owned accounts track the merchant's money at a provider: never KREDI's cash. */
export const accountingAccounts = pgTable("accounting_accounts", {
  id: id(),
  code: text("code").notNull().unique(),
  kind: text("kind").notNull(),
  normalSide: text("normal_side").notNull(),
  ownerType: text("owner_type").notNull(),
  merchantId: uuid("merchant_id").references(() => merchants.id),
  provider: text("provider"),
  currency: text("currency").notNull().default("MAD"),
  createdAt: createdAt(),
});

export const journalEntries = pgTable(
  "journal_entries",
  {
    id: id(),
    reference: text("reference").notNull().unique(), // JE-XXXXXXXX
    dedupeKey: text("dedupe_key").notNull().unique(),
    sourceType: text("source_type").notNull(),
    sourceId: text("source_id").notNull(),
    description: text("description").notNull(),
    currency: text("currency").notNull().default("MAD"),
    reversesEntryId: uuid("reverses_entry_id").unique(),
    correlationId: text("correlation_id"),
    createdBy: uuid("created_by").references(() => users.id),
    postedAt: timestamp("posted_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("journal_entries_source_idx").on(t.sourceType, t.sourceId), index("journal_entries_posted_idx").on(t.postedAt)],
);

export const journalLines = pgTable(
  "journal_lines",
  {
    id: id(),
    entryId: uuid("entry_id").notNull().references(() => journalEntries.id),
    accountId: uuid("account_id").notNull().references(() => accountingAccounts.id),
    side: text("side").notNull(), // debit | credit
    amountMinor: money("amount_minor").notNull(),
    currency: text("currency").notNull().default("MAD"),
  },
  (t) => [index("journal_lines_entry_idx").on(t.entryId), index("journal_lines_account_idx").on(t.accountId)],
);

/** Provider statement lines (what the provider says happened), imported, never edited. */
export const providerTransactions = pgTable(
  "provider_transactions",
  {
    id: id(),
    provider: text("provider").notNull(),
    providerTxnId: text("provider_txn_id").notNull(),
    kind: text("kind").notNull(), // payment | refund | fee | adjustment | chargeback
    providerReference: text("provider_reference"),
    amountMinor: money("amount_minor").notNull(),
    currency: text("currency").notNull(),
    status: text("status").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    settlementReference: text("settlement_reference"),
    raw: jsonb("raw").notNull().default({}),
    importedAt: timestamp("imported_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("provider_transactions_txn_uq").on(t.provider, t.providerTxnId), index("provider_transactions_ref_idx").on(t.provider, t.providerReference)],
);

export const financialReconciliationRuns = pgTable("financial_reconciliation_runs", {
  id: id(),
  reference: text("reference").notNull().unique(), // RCN-XXXXXXXX
  provider: text("provider").notNull(),
  scope: text("scope").notNull(), // payments | settlement
  windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
  windowEnd: timestamp("window_end", { withTimezone: true }).notNull(),
  status: text("status").notNull().default("open"),
  krediCount: integer("kredi_count").notNull().default(0),
  providerCount: integer("provider_count").notNull().default(0),
  matchedCount: integer("matched_count").notNull().default(0),
  unmatchedCount: integer("unmatched_count").notNull().default(0),
  exceptionCount: integer("exception_count").notNull().default(0),
  krediTotalMinor: money("kredi_total_minor").notNull().default(0),
  providerTotalMinor: money("provider_total_minor").notNull().default(0),
  differenceMinor: money("difference_minor").notNull().default(0),
  startedBy: uuid("started_by").references(() => users.id),
  correlationId: text("correlation_id"),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  closedAt: timestamp("closed_at", { withTimezone: true }),
  closedBy: uuid("closed_by").references(() => users.id),
});

export const reconciliationMatches = pgTable("reconciliation_matches", {
  id: id(),
  runId: uuid("run_id").notNull().references(() => financialReconciliationRuns.id),
  paymentId: uuid("payment_id").references(() => payments.id),
  refundId: uuid("refund_id").references(() => paymentRefunds.id),
  providerTransactionId: uuid("provider_transaction_id").references(() => providerTransactions.id),
  settlementItemId: uuid("settlement_item_id"),
  result: text("result").notNull(), // matched | unmatched | mismatch
  rule: text("rule").notNull(),
  detail: jsonb("detail").notNull().default({}),
  createdAt: createdAt(),
});

export const reconciliationExceptions = pgTable("reconciliation_exceptions", {
  id: id(),
  reference: text("reference").notNull().unique(), // RCX-XXXXXXXX
  runId: uuid("run_id").references(() => financialReconciliationRuns.id),
  type: text("type").notNull(),
  severity: text("severity").notNull(),
  provider: text("provider").notNull(),
  internalReference: text("internal_reference"),
  externalReference: text("external_reference"),
  paymentId: uuid("payment_id").references(() => payments.id),
  settlementBatchId: uuid("settlement_batch_id"),
  shopId: uuid("shop_id").references(() => shops.id),
  amountMinor: money("amount_minor"),
  expectedMinor: money("expected_minor"),
  differenceMinor: money("difference_minor"),
  currency: text("currency").notNull().default("MAD"),
  status: text("status").notNull().default("open"),
  dedupeKey: text("dedupe_key").notNull(),
  detail: jsonb("detail").notNull().default({}),
  assignedTo: uuid("assigned_to").references(() => users.id),
  resolution: text("resolution"),
  resolvedBy: uuid("resolved_by").references(() => users.id),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  approvalId: uuid("approval_id"),
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const reconciliationExceptionEvents = pgTable("reconciliation_exception_events", {
  id: id(),
  exceptionId: uuid("exception_id").notNull().references(() => reconciliationExceptions.id),
  fromStatus: text("from_status"),
  toStatus: text("to_status").notNull(),
  actorId: uuid("actor_id").references(() => users.id),
  note: text("note"),
  requestId: text("request_id"),
  createdAt: createdAt(),
});

export const settlementBatches = pgTable("settlement_batches", {
  id: id(),
  reference: text("reference").notNull().unique(), // STB-XXXXXXXX
  provider: text("provider").notNull(),
  providerSettlementRef: text("provider_settlement_ref").notNull(),
  currency: text("currency").notNull().default("MAD"),
  settlementDate: text("settlement_date").notNull(), // YYYY-MM-DD (date)
  grossMinor: money("gross_minor").notNull(),
  feesMinor: money("fees_minor").notNull(),
  adjustmentsMinor: money("adjustments_minor").notNull().default(0),
  netMinor: money("net_minor").notNull(),
  itemCount: integer("item_count").notNull(),
  status: text("status").notNull().default("created"),
  reconciliationStatus: text("reconciliation_status").notNull().default("open"),
  correlationId: text("correlation_id"),
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  settledAt: timestamp("settled_at", { withTimezone: true }),
});

export const settlementItems = pgTable("settlement_items", {
  id: id(),
  batchId: uuid("batch_id").notNull().references(() => settlementBatches.id),
  providerTxnId: text("provider_txn_id").notNull(),
  kind: text("kind").notNull(), // payment | refund
  providerReference: text("provider_reference"),
  paymentId: uuid("payment_id").references(() => payments.id),
  refundId: uuid("refund_id").references(() => paymentRefunds.id),
  merchantId: uuid("merchant_id").references(() => merchants.id),
  shopId: uuid("shop_id").references(() => shops.id),
  grossMinor: money("gross_minor").notNull(),
  feeMinor: money("fee_minor").notNull(),
  netMinor: money("net_minor").notNull(),
  expectedFeeMinor: money("expected_fee_minor"),
  feeScheduleId: uuid("fee_schedule_id").references(() => feeSchedules.id),
  feeScheduleVersion: integer("fee_schedule_version"),
  currency: text("currency").notNull().default("MAD"),
  createdAt: createdAt(),
});

export const settlementAdjustments = pgTable("settlement_adjustments", {
  id: id(),
  batchId: uuid("batch_id").notNull().references(() => settlementBatches.id),
  source: text("source").notNull(), // provider | manual
  amountMinor: money("amount_minor").notNull(),
  currency: text("currency").notNull().default("MAD"),
  reason: text("reason").notNull(),
  evidence: text("evidence"),
  status: text("status").notNull(), // pending_approval | posted | rejected
  requestedBy: uuid("requested_by").references(() => users.id),
  approvalId: uuid("approval_id"),
  journalEntryId: uuid("journal_entry_id").references(() => journalEntries.id),
  createdAt: createdAt(),
});

// ---------------------------------------------------------------- Phase 20 commerce OS (migration 0019)
// Constraints, triggers and partial indexes live in the SQL migration; this mirror
// declares columns and the keys that queries target. Quantities are integer
// thousandths of the product unit (`*_milli`). No commerce table holds a balance.

export type CommerceFeature = "pos" | "inventory" | "procurement" | "crm" | "cash" | "orders" | "automation";

export const commerceActivations = pgTable(
  "commerce_activations",
  {
    id: id(),
    merchantId: uuid("merchant_id").notNull().references(() => merchants.id),
    feature: text("feature").notNull().$type<CommerceFeature>(),
    status: text("status").notNull().$type<"active" | "inactive">(),
    changedBy: uuid("changed_by").notNull().references(() => users.id),
    changedAt: timestamp("changed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("commerce_activations_uq").on(t.merchantId, t.feature)],
);

export const commerceSettings = pgTable("commerce_settings", {
  id: id(),
  merchantId: uuid("merchant_id").notNull().references(() => merchants.id),
  shopId: uuid("shop_id").references(() => shops.id),
  key: text("key").notNull(),
  value: jsonb("value").notNull(),
  updatedBy: uuid("updated_by").notNull().references(() => users.id),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const productCategories = pgTable("product_categories", {
  id: id(),
  merchantId: uuid("merchant_id").notNull().references(() => merchants.id),
  name: text("name").notNull(),
  status: text("status").notNull().default("active").$type<"active" | "archived">(),
  createdAt: createdAt(),
});

export type ProductUnit = "piece" | "pack" | "box" | "kg" | "g" | "l" | "ml" | "m";

export const products = pgTable(
  "products",
  {
    id: id(),
    merchantId: uuid("merchant_id").notNull().references(() => merchants.id),
    sku: text("sku").notNull(),
    barcode: text("barcode"),
    name: text("name").notNull(),
    nameSearch: text("name_search").notNull().default(""),
    description: text("description"),
    categoryId: uuid("category_id"),
    unit: text("unit").notNull().default("piece").$type<ProductUnit>(),
    taxRateBp: integer("tax_rate_bp").notNull().default(0),
    costMinor: money("cost_minor"),
    trackStock: boolean("track_stock").notNull().default(true),
    lowStockMilli: money("low_stock_milli"),
    overstockMilli: money("overstock_milli"),
    status: text("status").notNull().default("active").$type<"active" | "archived">(),
    variantOf: uuid("variant_of"),
    variantLabel: text("variant_label"),
    imageUrl: text("image_url"),
    createdBy: uuid("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("products_name_search_idx").on(t.merchantId, t.nameSearch)],
);

export const productPrices = pgTable("product_prices", {
  id: id(),
  merchantId: uuid("merchant_id").notNull().references(() => merchants.id),
  productId: uuid("product_id").notNull(),
  shopId: uuid("shop_id"),
  kind: text("kind").notNull().default("regular").$type<"regular" | "promo">(),
  priceMinor: money("price_minor").notNull(),
  currency: text("currency").notNull().default("MAD"),
  effectiveFrom: timestamp("effective_from", { withTimezone: true }).notNull().defaultNow(),
  effectiveTo: timestamp("effective_to", { withTimezone: true }),
  reason: text("reason"),
  createdBy: uuid("created_by").notNull().references(() => users.id),
  createdAt: createdAt(),
});

export const promotions = pgTable("promotions", {
  id: id(),
  merchantId: uuid("merchant_id").notNull().references(() => merchants.id),
  shopId: uuid("shop_id"),
  name: text("name").notNull(),
  kind: text("kind").notNull().$type<"percent_cart" | "amount_cart" | "percent_product">(),
  percentBp: integer("percent_bp"),
  amountMinor: money("amount_minor"),
  productIds: jsonb("product_ids").notNull().default([]).$type<string[]>(),
  minSubtotalMinor: money("min_subtotal_minor").notNull().default(0),
  startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
  endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
  usageLimit: integer("usage_limit"),
  uses: integer("uses").notNull().default(0),
  status: text("status").notNull().default("active").$type<"active" | "ended">(),
  createdBy: uuid("created_by").notNull().references(() => users.id),
  createdAt: createdAt(),
});

export const stockLocations = pgTable("stock_locations", {
  id: id(),
  merchantId: uuid("merchant_id").notNull().references(() => merchants.id),
  shopId: uuid("shop_id").notNull(),
  kind: text("kind").notNull().default("shop").$type<"shop" | "warehouse">(),
  name: text("name").notNull(),
  status: text("status").notNull().default("active").$type<"active" | "archived">(),
  createdAt: createdAt(),
});

export const MOVEMENT_TYPES = ["PURCHASE", "SALE", "RETURN", "TRANSFER_IN", "TRANSFER_OUT", "ADJUSTMENT", "DAMAGE", "LOSS", "OPENING_BALANCE"] as const;
export type MovementType = (typeof MOVEMENT_TYPES)[number];
export type MovementSource = "sale" | "sale_return" | "purchase_receipt" | "transfer" | "stock_count" | "manual" | "import" | "order";

export const inventoryMovements = pgTable(
  "inventory_movements",
  {
    id: id(),
    merchantId: uuid("merchant_id").notNull().references(() => merchants.id),
    locationId: uuid("location_id").notNull(),
    productId: uuid("product_id").notNull(),
    type: text("type").notNull().$type<MovementType>(),
    qtyMilli: money("qty_milli").notNull(),
    unitCostMinor: money("unit_cost_minor"),
    sourceType: text("source_type").notNull().$type<MovementSource>(),
    sourceId: uuid("source_id"),
    operationId: text("operation_id").notNull(),
    reason: text("reason"),
    actorUserId: uuid("actor_user_id").notNull().references(() => users.id),
    deviceId: text("device_id"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("inventory_movements_op_uq").on(t.locationId, t.operationId), index("inventory_movements_stock_idx").on(t.locationId, t.productId, t.createdAt)],
);

export const stockLevels = pgTable(
  "stock_levels",
  {
    locationId: uuid("location_id").notNull().references(() => stockLocations.id),
    productId: uuid("product_id").notNull().references(() => products.id),
    onHandMilli: money("on_hand_milli").notNull().default(0),
    reservedMilli: money("reserved_milli").notNull().default(0),
    lastMovementId: uuid("last_movement_id"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ name: "stock_levels_pk", columns: [t.locationId, t.productId] })],
);

export const stockCounts = pgTable("stock_counts", {
  id: id(),
  merchantId: uuid("merchant_id").notNull().references(() => merchants.id),
  locationId: uuid("location_id").notNull(),
  status: text("status").notNull().default("open").$type<"open" | "submitted" | "approved" | "rejected" | "cancelled">(),
  approvalRequired: boolean("approval_required").notNull().default(false),
  createdBy: uuid("created_by").notNull().references(() => users.id),
  submittedBy: uuid("submitted_by").references(() => users.id),
  reviewedBy: uuid("reviewed_by").references(() => users.id),
  reviewReason: text("review_reason"),
  createdAt: createdAt(),
  submittedAt: timestamp("submitted_at", { withTimezone: true }),
  reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
});

export const stockCountLines = pgTable(
  "stock_count_lines",
  {
    countId: uuid("count_id").notNull().references(() => stockCounts.id),
    productId: uuid("product_id").notNull().references(() => products.id),
    countedMilli: money("counted_milli").notNull(),
    expectedMilli: money("expected_milli"),
    differenceMilli: money("difference_milli"),
    reason: text("reason"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ name: "stock_count_lines_pk", columns: [t.countId, t.productId] })],
);

export const stockTransfers = pgTable("stock_transfers", {
  id: id(),
  merchantId: uuid("merchant_id").notNull().references(() => merchants.id),
  fromLocationId: uuid("from_location_id").notNull(),
  toLocationId: uuid("to_location_id").notNull(),
  status: text("status").notNull().default("draft").$type<"draft" | "sent" | "received" | "cancelled">(),
  discrepancy: boolean("discrepancy").notNull().default(false),
  note: text("note"),
  createdBy: uuid("created_by").notNull().references(() => users.id),
  sentBy: uuid("sent_by").references(() => users.id),
  receivedBy: uuid("received_by").references(() => users.id),
  cancelledBy: uuid("cancelled_by").references(() => users.id),
  createdAt: createdAt(),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  receivedAt: timestamp("received_at", { withTimezone: true }),
});

export const stockTransferLines = pgTable(
  "stock_transfer_lines",
  {
    transferId: uuid("transfer_id").notNull().references(() => stockTransfers.id),
    productId: uuid("product_id").notNull().references(() => products.id),
    qtySentMilli: money("qty_sent_milli").notNull(),
    qtyReceivedMilli: money("qty_received_milli"),
  },
  (t) => [primaryKey({ name: "stock_transfer_lines_pk", columns: [t.transferId, t.productId] })],
);

export const cashRegisters = pgTable("cash_registers", {
  id: id(),
  shopId: uuid("shop_id").notNull().references(() => shops.id),
  name: text("name").notNull(),
  status: text("status").notNull().default("active").$type<"active" | "archived">(),
  createdAt: createdAt(),
});

export const cashSessions = pgTable("cash_sessions", {
  id: id(),
  shopId: uuid("shop_id").notNull().references(() => shops.id),
  registerId: uuid("register_id").notNull().references(() => cashRegisters.id),
  status: text("status").notNull().default("open").$type<"open" | "closed">(),
  openedBy: uuid("opened_by").notNull().references(() => users.id),
  openingFloatMinor: money("opening_float_minor").notNull(),
  openedAt: timestamp("opened_at", { withTimezone: true }).notNull().defaultNow(),
  closedBy: uuid("closed_by").references(() => users.id),
  closedAt: timestamp("closed_at", { withTimezone: true }),
  countedMinor: money("counted_minor"),
  expectedMinor: money("expected_minor"),
  varianceMinor: money("variance_minor"),
  reviewStatus: text("review_status").notNull().default("none").$type<"none" | "required" | "reviewed">(),
  reviewedBy: uuid("reviewed_by").references(() => users.id),
  reviewNote: text("review_note"),
  reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
});

export const cashMovements = pgTable(
  "cash_movements",
  {
    id: id(),
    sessionId: uuid("session_id").notNull().references(() => cashSessions.id),
    shopId: uuid("shop_id").notNull().references(() => shops.id),
    type: text("type").notNull().$type<"sale" | "refund" | "add" | "remove">(),
    amountMinor: money("amount_minor").notNull(),
    saleId: uuid("sale_id"),
    returnId: uuid("return_id"),
    reason: text("reason"),
    operationId: text("operation_id").notNull(),
    actorUserId: uuid("actor_user_id").notNull().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("cash_movements_op_uq").on(t.sessionId, t.operationId)],
);

export type SaleStatus = "draft" | "confirmed" | "completed" | "cancelled" | "returned" | "partially_returned";

export const sales = pgTable(
  "sales",
  {
    id: id(),
    merchantId: uuid("merchant_id").notNull().references(() => merchants.id),
    shopId: uuid("shop_id").notNull(),
    accountId: uuid("account_id"),
    status: text("status").notNull().$type<SaleStatus>(),
    receiptNumber: text("receipt_number").notNull(),
    subtotalMinor: money("subtotal_minor").notNull().default(0),
    discountMinor: money("discount_minor").notNull().default(0),
    taxMinor: money("tax_minor").notNull().default(0),
    totalMinor: money("total_minor").notNull().default(0),
    cashMinor: money("cash_minor").notNull().default(0),
    creditMinor: money("credit_minor").notNull().default(0),
    returnedMinor: money("returned_minor").notNull().default(0),
    currency: text("currency").notNull().default("MAD"),
    channel: text("channel").notNull().default("pos").$type<"pos" | "order">(),
    source: text("source").notNull().default("merchant_app").$type<"merchant_app" | "offline_sync">(),
    clientOperationId: text("client_operation_id").notNull(),
    payloadHash: text("payload_hash").notNull(),
    promotionId: uuid("promotion_id"),
    cashSessionId: uuid("cash_session_id"),
    orderId: uuid("order_id"),
    creditTransactionId: uuid("credit_transaction_id"),
    locationId: uuid("location_id"),
    createdBy: uuid("created_by").notNull().references(() => users.id),
    deviceId: text("device_id"),
    clientRecordedAt: timestamp("client_recorded_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("sales_shop_op_uq").on(t.shopId, t.clientOperationId), index("sales_shop_created_idx").on(t.shopId, t.createdAt)],
);

export const saleLines = pgTable("sale_lines", {
  id: id(),
  saleId: uuid("sale_id").notNull().references(() => sales.id),
  lineNo: integer("line_no").notNull(),
  productId: uuid("product_id"),
  name: text("name").notNull(),
  sku: text("sku"),
  unit: text("unit").notNull(),
  qtyMilli: money("qty_milli").notNull(),
  unitPriceMinor: money("unit_price_minor").notNull(),
  priceId: uuid("price_id"),
  priceSource: text("price_source").notNull().$type<"catalog" | "manual" | "open_item" | "device_offline">(),
  discountMinor: money("discount_minor").notNull().default(0),
  discountSource: text("discount_source").$type<"manual" | "promotion" | null>(),
  taxRateBp: integer("tax_rate_bp").notNull().default(0),
  taxMinor: money("tax_minor").notNull().default(0),
  grossMinor: money("gross_minor").notNull(),
  lineTotalMinor: money("line_total_minor").notNull(),
  returnedQtyMilli: money("returned_qty_milli").notNull().default(0),
});

export const saleTenders = pgTable("sale_tenders", {
  id: id(),
  saleId: uuid("sale_id").notNull().references(() => sales.id),
  method: text("method").notNull().$type<"cash" | "credit">(),
  amountMinor: money("amount_minor").notNull(),
  ledgerTransactionId: uuid("ledger_transaction_id"),
  cashSaleId: uuid("cash_sale_id"),
  createdAt: createdAt(),
});

export const saleStatusEvents = pgTable("sale_status_events", {
  id: id(),
  saleId: uuid("sale_id").notNull().references(() => sales.id),
  fromStatus: text("from_status"),
  toStatus: text("to_status").notNull(),
  actorUserId: uuid("actor_user_id").notNull().references(() => users.id),
  reason: text("reason"),
  createdAt: createdAt(),
});

export type ReturnReason = "damaged" | "wrong_item" | "customer_changed_mind" | "expired" | "other";

export const saleReturns = pgTable(
  "sale_returns",
  {
    id: id(),
    saleId: uuid("sale_id").notNull().references(() => sales.id),
    shopId: uuid("shop_id").notNull().references(() => shops.id),
    clientOperationId: text("client_operation_id").notNull(),
    reason: text("reason").notNull().$type<ReturnReason>(),
    restock: boolean("restock").notNull(),
    totalMinor: money("total_minor").notNull(),
    creditReducedMinor: money("credit_reduced_minor").notNull().default(0),
    cashRefundedMinor: money("cash_refunded_minor").notNull().default(0),
    ledgerReversalId: uuid("ledger_reversal_id"),
    ledgerReplacementId: uuid("ledger_replacement_id"),
    cashSessionId: uuid("cash_session_id"),
    createdBy: uuid("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("sale_returns_op_uq").on(t.shopId, t.clientOperationId)],
);

export const saleReturnLines = pgTable(
  "sale_return_lines",
  {
    returnId: uuid("return_id").notNull().references(() => saleReturns.id),
    saleLineId: uuid("sale_line_id").notNull().references(() => saleLines.id),
    qtyMilli: money("qty_milli").notNull(),
    amountMinor: money("amount_minor").notNull(),
  },
  (t) => [primaryKey({ name: "sale_return_lines_pk", columns: [t.returnId, t.saleLineId] })],
);

export type OrderStatus = "draft" | "placed" | "confirmed" | "preparing" | "ready" | "fulfilled" | "cancelled" | "returned";
export type OrderChannel = "in_store" | "online" | "qr" | "partner" | "delivery";

export const orders = pgTable(
  "orders",
  {
    id: id(),
    merchantId: uuid("merchant_id").notNull().references(() => merchants.id),
    shopId: uuid("shop_id").notNull(),
    accountId: uuid("account_id"),
    channel: text("channel").notNull().$type<OrderChannel>(),
    status: text("status").notNull().$type<OrderStatus>(),
    number: text("number").notNull(),
    note: text("note"),
    clientOperationId: text("client_operation_id").notNull(),
    saleId: uuid("sale_id"),
    placedAt: timestamp("placed_at", { withTimezone: true }),
    createdBy: uuid("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("orders_shop_op_uq").on(t.shopId, t.clientOperationId)],
);

export const orderLines = pgTable(
  "order_lines",
  {
    orderId: uuid("order_id").notNull().references(() => orders.id),
    productId: uuid("product_id").notNull().references(() => products.id),
    qtyMilli: money("qty_milli").notNull(),
  },
  (t) => [primaryKey({ name: "order_lines_pk", columns: [t.orderId, t.productId] })],
);

export const orderEvents = pgTable("order_events", {
  id: id(),
  orderId: uuid("order_id").notNull().references(() => orders.id),
  fromStatus: text("from_status"),
  toStatus: text("to_status").notNull(),
  actorUserId: uuid("actor_user_id").notNull().references(() => users.id),
  reason: text("reason"),
  createdAt: createdAt(),
});

export const suppliers = pgTable("suppliers", {
  id: id(),
  merchantId: uuid("merchant_id").notNull().references(() => merchants.id),
  name: text("name").notNull(),
  nameSearch: text("name_search").notNull().default(""),
  reference: text("reference"),
  contactName: text("contact_name"),
  phone: text("phone"),
  email: text("email"),
  leadTimeDays: integer("lead_time_days"),
  status: text("status").notNull().default("active").$type<"active" | "archived">(),
  createdBy: uuid("created_by").notNull().references(() => users.id),
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const supplierProducts = pgTable(
  "supplier_products",
  {
    supplierId: uuid("supplier_id").notNull(),
    productId: uuid("product_id").notNull(),
    merchantId: uuid("merchant_id").notNull().references(() => merchants.id),
    supplierSku: text("supplier_sku"),
    costMinor: money("cost_minor"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ name: "supplier_products_pk", columns: [t.supplierId, t.productId] })],
);

export type PurchaseOrderStatus = "draft" | "submitted" | "approved" | "ordered" | "partially_received" | "received" | "cancelled";

export const purchaseOrders = pgTable("purchase_orders", {
  id: id(),
  merchantId: uuid("merchant_id").notNull().references(() => merchants.id),
  shopId: uuid("shop_id").notNull(),
  locationId: uuid("location_id").notNull(),
  supplierId: uuid("supplier_id").notNull(),
  number: text("number").notNull(),
  status: text("status").notNull().default("draft").$type<PurchaseOrderStatus>(),
  totalMinor: money("total_minor").notNull().default(0),
  currency: text("currency").notNull().default("MAD"),
  approvalRequired: boolean("approval_required").notNull().default(false),
  paymentStatus: text("payment_status").notNull().default("unpaid").$type<"unpaid" | "partial" | "paid">(),
  expectedAt: timestamp("expected_at", { withTimezone: true }),
  createdBy: uuid("created_by").notNull().references(() => users.id),
  submittedBy: uuid("submitted_by").references(() => users.id),
  approvedBy: uuid("approved_by").references(() => users.id),
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const purchaseOrderLines = pgTable(
  "purchase_order_lines",
  {
    poId: uuid("po_id").notNull().references(() => purchaseOrders.id),
    productId: uuid("product_id").notNull().references(() => products.id),
    qtyOrderedMilli: money("qty_ordered_milli").notNull(),
    unitCostMinor: money("unit_cost_minor").notNull(),
    qtyReceivedMilli: money("qty_received_milli").notNull().default(0),
  },
  (t) => [primaryKey({ name: "purchase_order_lines_pk", columns: [t.poId, t.productId] })],
);

export const purchaseOrderEvents = pgTable("purchase_order_events", {
  id: id(),
  poId: uuid("po_id").notNull().references(() => purchaseOrders.id),
  fromStatus: text("from_status"),
  toStatus: text("to_status").notNull(),
  actorUserId: uuid("actor_user_id").notNull().references(() => users.id),
  reason: text("reason"),
  createdAt: createdAt(),
});

export const purchaseReceipts = pgTable(
  "purchase_receipts",
  {
    id: id(),
    poId: uuid("po_id").notNull().references(() => purchaseOrders.id),
    operationId: text("operation_id").notNull(),
    lines: jsonb("lines").notNull().$type<{ productId: string; qtyMilli: number }[]>(),
    discrepancies: jsonb("discrepancies").notNull().default([]).$type<{ productId: string; kind: string; orderedMilli: number; receivedMilli: number }[]>(),
    receivedBy: uuid("received_by").notNull().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("purchase_receipts_op_uq").on(t.poId, t.operationId)],
);

export const customerTags = pgTable(
  "customer_tags",
  {
    id: id(),
    shopId: uuid("shop_id").notNull(),
    accountId: uuid("account_id").notNull(),
    tag: text("tag").notNull(),
    createdBy: uuid("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("customer_tags_uq").on(t.accountId, t.tag)],
);

export const customerNotes = pgTable("customer_notes", {
  id: id(),
  shopId: uuid("shop_id").notNull(),
  accountId: uuid("account_id").notNull(),
  category: text("category").notNull().$type<"preference" | "service" | "delivery" | "general">(),
  body: text("body").notNull(),
  visibility: text("visibility").notNull().default("staff").$type<"staff" | "managers">(),
  createdBy: uuid("created_by").notNull().references(() => users.id),
  createdAt: createdAt(),
  deletedBy: uuid("deleted_by").references(() => users.id),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
});

export type AutomationTrigger = "low_stock" | "sale_completed" | "purchase_received" | "new_customer" | "payment_completed" | "large_outstanding_balance" | "customer_inactive";
export type AutomationAction = "create_task" | "request_approval" | "recommend_reorder" | "notify_team";
export type AutomationStatus = "active" | "paused" | "disabled" | "failed";

export const automations = pgTable("automations", {
  id: id(),
  merchantId: uuid("merchant_id").notNull().references(() => merchants.id),
  shopId: uuid("shop_id").notNull(),
  name: text("name").notNull(),
  trigger: text("trigger").notNull().$type<AutomationTrigger>(),
  conditions: jsonb("conditions").notNull().default({}).$type<Record<string, unknown>>(),
  action: text("action").notNull().$type<AutomationAction>(),
  actionConfig: jsonb("action_config").notNull().default({}).$type<Record<string, unknown>>(),
  status: text("status").notNull().default("active").$type<AutomationStatus>(),
  ownerUserId: uuid("owner_user_id").notNull().references(() => users.id),
  maxRunsPerHour: integer("max_runs_per_hour").notNull().default(20),
  consecutiveFailures: integer("consecutive_failures").notNull().default(0),
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const automationRuns = pgTable(
  "automation_runs",
  {
    id: id(),
    automationId: uuid("automation_id").notNull().references(() => automations.id),
    shopId: uuid("shop_id").notNull().references(() => shops.id),
    trigger: text("trigger").notNull(),
    eventKey: text("event_key").notNull(),
    correlationId: text("correlation_id"),
    depth: integer("depth").notNull().default(0),
    status: text("status").notNull().$type<"succeeded" | "skipped" | "failed">(),
    input: jsonb("input").notNull().default({}).$type<Record<string, unknown>>(),
    result: jsonb("result").$type<Record<string, unknown> | null>(),
    error: text("error"),
    attempt: integer("attempt").notNull().default(1),
    durationMs: integer("duration_ms").notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("automation_runs_dedupe_uq").on(t.automationId, t.eventKey, t.attempt)],
);

export const automationCursors = pgTable("automation_cursors", {
  name: text("name").primaryKey(),
  lastCreatedAt: timestamp("last_created_at", { withTimezone: true }).notNull(),
  lastId: uuid("last_id"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const commerceTasks = pgTable(
  "commerce_tasks",
  {
    id: id(),
    shopId: uuid("shop_id").notNull().references(() => shops.id),
    kind: text("kind").notNull().$type<"task" | "approval_request" | "recommendation" | "alert">(),
    title: text("title").notNull(),
    body: jsonb("body").notNull().default({}).$type<Record<string, unknown>>(),
    source: text("source").notNull().$type<"automation" | "intelligence" | "user" | "system">(),
    automationId: uuid("automation_id"),
    relatedType: text("related_type"),
    relatedId: uuid("related_id"),
    status: text("status").notNull().default("open").$type<"open" | "done" | "dismissed">(),
    dedupeKey: text("dedupe_key").notNull(),
    resolvedBy: uuid("resolved_by").references(() => users.id),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("commerce_tasks_dedupe_uq").on(t.shopId, t.dedupeKey)],
);

export const commerceImports = pgTable("commerce_imports", {
  id: id(),
  merchantId: uuid("merchant_id").notNull().references(() => merchants.id),
  shopId: uuid("shop_id").notNull().references(() => shops.id),
  kind: text("kind").notNull().$type<"products" | "suppliers" | "opening_stock">(),
  status: text("status").notNull().default("preview").$type<"preview" | "approved" | "processing" | "completed" | "failed" | "cancelled">(),
  fileHash: text("file_hash").notNull(),
  rows: jsonb("rows").notNull().$type<Record<string, unknown>[]>(),
  errors: jsonb("errors").notNull().default([]).$type<{ row: number; field: string; code: string }[]>(),
  duplicates: jsonb("duplicates").notNull().default([]).$type<{ row: number; key: string }[]>(),
  totalRows: integer("total_rows").notNull(),
  processedRows: integer("processed_rows").notNull().default(0),
  appliedRows: integer("applied_rows").notNull().default(0),
  createdBy: uuid("created_by").notNull().references(() => users.id),
  approvedBy: uuid("approved_by").references(() => users.id),
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// ---------------------------------------------------------------- marketplace (Phase 21)

export const MARKETPLACE_CATEGORY_KINDS = ["supplier", "logistics", "business_service", "technology", "professional"] as const;
export type MarketplaceCategoryKind = (typeof MARKETPLACE_CATEGORY_KINDS)[number];

export const marketplaceCategories = pgTable("marketplace_categories", {
  id: id(),
  code: text("code").notNull().unique(),
  name: text("name").notNull(),
  nameAr: text("name_ar"),
  description: text("description"),
  kind: text("kind").notNull().$type<MarketplaceCategoryKind>(),
  icon: text("icon"),
  sortOrder: integer("sort_order").notNull().default(0),
  active: boolean("active").notNull().default(true),
  createdAt: createdAt(),
});

export const PROVIDER_STATUSES = ["applied", "under_review", "verified", "active", "suspended", "revoked"] as const;
export type ProviderStatus = (typeof PROVIDER_STATUSES)[number];

export const marketplaceProviders = pgTable(
  "marketplace_providers",
  {
    id: id(),
    merchantId: uuid("merchant_id").notNull().references(() => merchants.id),
    name: text("name").notNull(),
    nameSearch: text("name_search").notNull().default(""),
    slug: text("slug").notNull().unique(),
    description: text("description"),
    logoUrl: text("logo_url"),
    categoryCodes: jsonb("category_codes").notNull().default([]).$type<string[]>(),
    businessRegistration: text("business_registration"),
    ice: text("ice"),
    phone: text("phone").notNull(),
    email: text("email").notNull(),
    supportEmail: text("support_email"),
    operatingRegions: jsonb("operating_regions").notNull().default([]).$type<string[]>(),
    status: text("status").notNull().default("applied").$type<ProviderStatus>(),
    statusReason: text("status_reason"),
    verificationTier: text("verification_tier").notNull().default("standard").$type<"basic" | "standard" | "certified">(),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    verifiedBy: uuid("verified_by").references(() => users.id),
    ratingAvg: integer("rating_avg").notNull().default(0),
    ratingCount: integer("rating_count").notNull().default(0),
    orderCount: integer("order_count").notNull().default(0),
    commissionRateBp: integer("commission_rate_bp").notNull().default(200),
    createdBy: uuid("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("marketplace_providers_status_idx").on(t.status, t.ratingAvg),
    index("marketplace_providers_name_search_idx").on(t.nameSearch),
  ],
);

export const marketplaceProviderVerifications = pgTable("marketplace_provider_verifications", {
  id: id(),
  providerId: uuid("provider_id").notNull().references(() => marketplaceProviders.id),
  fromStatus: text("from_status").$type<ProviderStatus>(),
  toStatus: text("to_status").notNull().$type<ProviderStatus>(),
  actorUserId: uuid("actor_user_id").notNull().references(() => users.id),
  tier: text("tier").notNull().$type<"basic" | "standard" | "certified">(),
  documentsVerified: jsonb("documents_verified").notNull().default([]).$type<string[]>(),
  notes: text("notes"),
  createdAt: createdAt(),
});

export const LISTING_STATUSES = ["draft", "published", "archived"] as const;
export type ListingStatus = (typeof LISTING_STATUSES)[number];

export const marketplaceListings = pgTable(
  "marketplace_listings",
  {
    id: id(),
    providerId: uuid("provider_id").notNull().references(() => marketplaceProviders.id),
    categoryCode: text("category_code").notNull().references(() => marketplaceCategories.code),
    title: text("title").notNull(),
    titleSearch: text("title_search").notNull().default(""),
    description: text("description"),
    unit: text("unit").notNull().default("unit"),
    minOrderQtyMilli: money("min_order_qty_milli").notNull().default(1000),
    priceMinor: money("price_minor"),
    pricingModel: text("pricing_model").notNull().default("fixed").$type<"fixed" | "quote_required" | "tiered">(),
    currency: text("currency").notNull().default("MAD"),
    leadTimeDays: integer("lead_time_days").notNull().default(1),
    status: text("status").notNull().default("published").$type<ListingStatus>(),
    inventorySyncEnabled: boolean("inventory_sync_enabled").notNull().default(false),
    metadata: jsonb("metadata").notNull().default({}),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("marketplace_listings_provider_idx").on(t.providerId, t.status),
    index("marketplace_listings_search_idx").on(t.categoryCode, t.status),
  ],
);

export const marketplaceOffers = pgTable("marketplace_offers", {
  id: id(),
  listingId: uuid("listing_id").notNull().references(() => marketplaceListings.id),
  title: text("title").notNull(),
  description: text("description"),
  discountBp: integer("discount_bp"),
  fixedPriceMinor: money("fixed_price_minor"),
  minQuantityMilli: money("min_quantity_milli").notNull().default(1000),
  validFrom: timestamp("valid_from", { withTimezone: true }).notNull().defaultNow(),
  validUntil: timestamp("valid_until", { withTimezone: true }),
  active: boolean("active").notNull().default(true),
  createdAt: createdAt(),
});

export const QUOTE_STATUSES = ["requested", "quoted", "accepted", "rejected", "expired", "cancelled"] as const;
export type QuoteStatus = (typeof QUOTE_STATUSES)[number];

export const marketplaceQuotes = pgTable(
  "marketplace_quotes",
  {
    id: id(),
    reference: text("reference").notNull().unique(),
    providerId: uuid("provider_id").notNull().references(() => marketplaceProviders.id),
    shopId: uuid("shop_id").notNull().references(() => shops.id),
    merchantId: uuid("merchant_id").notNull().references(() => merchants.id),
    listingId: uuid("listing_id").references(() => marketplaceListings.id),
    status: text("status").notNull().default("requested").$type<QuoteStatus>(),
    version: integer("version").notNull().default(1),
    requestNotes: text("request_notes"),
    providerNotes: text("provider_notes"),
    subtotalMinor: money("subtotal_minor").notNull().default(0),
    taxMinor: money("tax_minor").notNull().default(0),
    shippingMinor: money("shipping_minor").notNull().default(0),
    totalMinor: money("total_minor").notNull().default(0),
    currency: text("currency").notNull().default("MAD"),
    validUntil: timestamp("valid_until", { withTimezone: true }),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    acceptedBy: uuid("accepted_by").references(() => users.id),
    createdBy: uuid("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("marketplace_quotes_shop_idx").on(t.shopId, t.status),
    index("marketplace_quotes_provider_idx").on(t.providerId, t.status),
  ],
);

export const marketplaceQuoteLines = pgTable(
  "marketplace_quote_lines",
  {
    id: id(),
    quoteId: uuid("quote_id").notNull().references(() => marketplaceQuotes.id),
    listingId: uuid("listing_id").references(() => marketplaceListings.id),
    description: text("description").notNull(),
    qtyMilli: money("qty_milli").notNull(),
    unit: text("unit").notNull(),
    unitPriceMinor: money("unit_price_minor").notNull(),
    lineTotalMinor: money("line_total_minor").notNull(),
  },
  (t) => [index("marketplace_quote_lines_quote_idx").on(t.quoteId)],
);

export const MARKETPLACE_ORDER_STATUSES = ["draft", "submitted", "confirmed", "processing", "fulfilling", "completed", "cancelled", "disputed"] as const;
export type MarketplaceOrderStatus = (typeof MARKETPLACE_ORDER_STATUSES)[number];

export const marketplaceOrders = pgTable(
  "marketplace_orders",
  {
    id: id(),
    orderNumber: text("order_number").notNull().unique(),
    providerId: uuid("provider_id").notNull().references(() => marketplaceProviders.id),
    shopId: uuid("shop_id").notNull().references(() => shops.id),
    merchantId: uuid("merchant_id").notNull().references(() => merchants.id),
    quoteId: uuid("quote_id").references(() => marketplaceQuotes.id),
    purchaseOrderId: uuid("purchase_order_id").references(() => purchaseOrders.id),
    paymentId: uuid("payment_id").references(() => payments.id),
    clientOperationId: text("client_operation_id").notNull(),
    status: text("status").notNull().default("submitted").$type<MarketplaceOrderStatus>(),
    subtotalMinor: money("subtotal_minor").notNull(),
    shippingMinor: money("shipping_minor").notNull().default(0),
    taxMinor: money("tax_minor").notNull().default(0),
    totalMinor: money("total_minor").notNull(),
    currency: text("currency").notNull().default("MAD"),
    paymentStatus: text("payment_status").notNull().default("pending").$type<"pending" | "authorized" | "captured" | "refunded" | "failed">(),
    fulfillmentStatus: text("fulfillment_status").notNull().default("unfulfilled").$type<"unfulfilled" | "partial" | "fulfilled" | "delivered">(),
    shippingAddress: jsonb("shipping_address").$type<{ address?: string; area?: string; city?: string; phone?: string; recipientName?: string }>(),
    deliveryNotes: text("delivery_notes"),
    cancellationReason: text("cancellation_reason"),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    createdBy: uuid("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("marketplace_orders_shop_op_uq").on(t.shopId, t.clientOperationId),
    index("marketplace_orders_shop_status_idx").on(t.shopId, t.status),
    index("marketplace_orders_provider_status_idx").on(t.providerId, t.status),
  ],
);

export const marketplaceOrderLines = pgTable(
  "marketplace_order_lines",
  {
    id: id(),
    orderId: uuid("order_id").notNull().references(() => marketplaceOrders.id),
    listingId: uuid("listing_id").references(() => marketplaceListings.id),
    description: text("description").notNull(),
    unit: text("unit").notNull(),
    qtyMilli: money("qty_milli").notNull(),
    unitPriceMinor: money("unit_price_minor").notNull(),
    lineTotalMinor: money("line_total_minor").notNull(),
    productId: uuid("product_id").references(() => products.id),
  },
  (t) => [index("marketplace_order_lines_order_idx").on(t.orderId)],
);

export const SHIPMENT_STATUSES = ["requested", "accepted", "pickup_scheduled", "picked_up", "in_transit", "delivered", "failed", "cancelled"] as const;
export type ShipmentStatus = (typeof SHIPMENT_STATUSES)[number];

export const marketplaceShipments = pgTable(
  "marketplace_shipments",
  {
    id: id(),
    orderId: uuid("order_id").notNull().references(() => marketplaceOrders.id),
    carrierProviderId: uuid("carrier_provider_id").references(() => marketplaceProviders.id),
    trackingReference: text("tracking_reference").notNull().unique(),
    status: text("status").notNull().default("requested").$type<ShipmentStatus>(),
    estimatedDeliveryAt: timestamp("estimated_delivery_at", { withTimezone: true }),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    proofOfDeliveryUrl: text("proof_of_delivery_url"),
    recipientSignatureName: text("recipient_signature_name"),
    lastError: text("last_error"),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("marketplace_shipments_order_idx").on(t.orderId)],
);

export const marketplaceShipmentEvents = pgTable(
  "marketplace_shipment_events",
  {
    id: id(),
    shipmentId: uuid("shipment_id").notNull().references(() => marketplaceShipments.id),
    fromStatus: text("from_status").$type<ShipmentStatus>(),
    toStatus: text("to_status").notNull().$type<ShipmentStatus>(),
    location: text("location"),
    description: text("description").notNull(),
    actorUserId: uuid("actor_user_id").references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index("marketplace_shipment_events_shipment_idx").on(t.shipmentId, t.createdAt)],
);

export const marketplaceCommissions = pgTable(
  "marketplace_commissions",
  {
    id: id(),
    orderId: uuid("order_id").notNull().references(() => marketplaceOrders.id),
    providerId: uuid("provider_id").notNull().references(() => marketplaceProviders.id),
    ruleVersion: text("rule_version").notNull().default("v1"),
    rateBp: integer("rate_bp").notNull(),
    orderAmountMinor: money("order_amount_minor").notNull(),
    commissionAmountMinor: money("commission_amount_minor").notNull(),
    status: text("status").notNull().default("pending").$type<"pending" | "cleared" | "waived" | "refunded">(),
    settlementBatchId: uuid("settlement_batch_id").references(() => settlementBatches.id),
    clearedAt: timestamp("cleared_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("marketplace_commissions_order_uq").on(t.orderId),
    index("marketplace_commissions_provider_idx").on(t.providerId, t.status),
  ],
);

export const marketplaceReviews = pgTable(
  "marketplace_reviews",
  {
    id: id(),
    orderId: uuid("order_id").notNull().references(() => marketplaceOrders.id),
    providerId: uuid("provider_id").notNull().references(() => marketplaceProviders.id),
    shopId: uuid("shop_id").notNull().references(() => shops.id),
    authorUserId: uuid("author_user_id").notNull().references(() => users.id),
    rating: integer("rating").notNull(),
    title: text("title"),
    body: text("body"),
    providerReply: text("provider_reply"),
    repliedAt: timestamp("replied_at", { withTimezone: true }),
    repliedBy: uuid("replied_by").references(() => users.id),
    status: text("status").notNull().default("published").$type<"published" | "flagged" | "removed">(),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("marketplace_reviews_order_uq").on(t.orderId),
    index("marketplace_reviews_provider_idx").on(t.providerId, t.status, t.rating),
  ],
);

export const DISPUTE_STATUSES = ["open", "under_review", "waiting_for_information", "resolved", "rejected", "closed"] as const;
export type DisputeStatus = (typeof DISPUTE_STATUSES)[number];

export const marketplaceDisputes = pgTable(
  "marketplace_disputes",
  {
    id: id(),
    reference: text("reference").notNull().unique(),
    orderId: uuid("order_id").notNull().references(() => marketplaceOrders.id),
    shopId: uuid("shop_id").notNull().references(() => shops.id),
    providerId: uuid("provider_id").notNull().references(() => marketplaceProviders.id),
    openedBy: uuid("opened_by").notNull().references(() => users.id),
    reason: text("reason").notNull().$type<"damaged_goods" | "missing_items" | "wrong_items" | "late_delivery" | "service_unperformed" | "billing_discrepancy" | "other">(),
    claimAmountMinor: money("claim_amount_minor").notNull(),
    status: text("status").notNull().default("open").$type<DisputeStatus>(),
    assignedAdminId: uuid("assigned_admin_id").references(() => users.id),
    resolution: text("resolution"),
    resolutionAction: text("resolution_action").$type<"refund_full" | "refund_partial" | "replacement" | "rejected" | "mutual_agreement">(),
    resolvedAmountMinor: money("resolved_amount_minor"),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("marketplace_disputes_order_idx").on(t.orderId),
    index("marketplace_disputes_status_idx").on(t.status, t.createdAt),
  ],
);

export const marketplaceDisputeEvents = pgTable(
  "marketplace_dispute_events",
  {
    id: id(),
    disputeId: uuid("dispute_id").notNull().references(() => marketplaceDisputes.id),
    actorUserId: uuid("actor_user_id").notNull().references(() => users.id),
    kind: text("kind").notNull(),
    body: text("body").notNull(),
    attachments: jsonb("attachments").notNull().default([]).$type<string[]>(),
    createdAt: createdAt(),
  },
  (t) => [index("marketplace_dispute_events_dispute_idx").on(t.disputeId, t.createdAt)],
);

