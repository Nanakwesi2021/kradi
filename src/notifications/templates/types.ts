/**
 * Customer notification templates (Phase 5 §32). Version-controlled in code,
 * one file per language, `{{variable}}` placeholders only. Bump TEMPLATE_VERSION
 * when wording changes: every notification row records the version it used.
 * Transactional messages only; there is no marketing template.
 */
export const TEMPLATE_VERSION = 2;

export const TEMPLATE_IDS = [
  "account_access_code",
  "customer_created",
  "customer_created_link",
  "credit_added",
  "credit_limit_reached",
  "payment_recorded",
  "payment_settled",
  "digital_payment_succeeded",
  "digital_payment_failed",
  "transaction_reversed",
  "payment_reminder",
] as const;
export type TemplateId = (typeof TEMPLATE_IDS)[number];

/** Variables each template needs (checked by tests and at render time). */
export const TEMPLATE_VARS: Record<TemplateId, readonly string[]> = {
  account_access_code: ["code"],
  customer_created: ["shopName"],
  customer_created_link: ["shopName", "url"],
  credit_added: ["shopName", "when", "amount", "balance", "reference"],
  credit_limit_reached: ["limit"],
  payment_recorded: ["shopName", "when", "amount", "balance", "reference"],
  payment_settled: ["shopName", "when", "amount", "reference"],
  digital_payment_succeeded: ["shopName", "when", "amount", "balance", "reference"],
  digital_payment_failed: ["shopName", "amount"],
  transaction_reversed: ["shopName", "date", "balance"],
  payment_reminder: ["shopName", "balance"],
};

export type TemplateSet = { readonly [K in TemplateId]: string } & { readonly emailSubject: string };
