/**
 * Network vocabulary (Phase 19). Closed lists: anything not here does not
 * exist. Plain constants (no server imports) so the UI and tests share them.
 */

/** Consent categories IMPLEMENTED, each justified by a product flow (NETWORK_CONSENT_ARCHITECTURE.md). */
export const CONSENT_CATEGORIES = ["identity_sharing", "contact_sharing"] as const;
export type ConsentCategory = (typeof CONSENT_CATEGORIES)[number];
/**
 * Categories considered and NOT implemented (no product requirement yet):
 * profile_sharing, transaction_sharing (never across merchants), marketing
 * (marketing_consents, Phase 11), partner_access (partners are authorized by
 * the merchant per shop; see partners.ts), data_export (the customer's own
 * action, no recipient), network_discovery (customers are never discoverable).
 */

export const CONSENT_PURPOSES = ["connect_merchant"] as const;
export type ConsentPurpose = (typeof CONSENT_PURPOSES)[number];
export const CONSENT_VERSION = "network-consent/1";

export const CONNECTION_STATUSES = ["requested", "pending", "accepted", "rejected", "suspended", "revoked", "expired"] as const;
export const MEMBERSHIP_STATUSES = ["invited", "pending", "active", "suspended", "revoked", "expired"] as const;
export const PARTICIPANT_TYPES = ["MERCHANT", "ORGANIZATION", "PARTNER", "SERVICE_PROVIDER", "INTEGRATION", "PLATFORM"] as const;

/** Partner scopes: READ ONLY plus webhook delivery. No write scope exists for partners. */
export const PARTNER_SCOPES = ["shop:read", "customer:read", "transaction:read", "report:read", "webhook:receive"] as const;
export type PartnerScope = (typeof PARTNER_SCOPES)[number];
/** Never grantable, whatever is requested (documented so a reviewer sees the refusal is deliberate). */
export const FORBIDDEN_SCOPES = ["database:write", "balance:write", "ledger:write", "payment:write", "customer:contact", "customer:write"] as const;

export const PARTNER_LIFECYCLE = ["applied", "review", "approved", "sandbox", "active", "suspended", "revoked"] as const;
export type PartnerLifecycle = (typeof PARTNER_LIFECYCLE)[number];
export const PARTNER_TRANSITIONS: Record<PartnerLifecycle, readonly PartnerLifecycle[]> = {
  applied: ["review", "revoked"],
  review: ["approved", "revoked"],
  approved: ["sandbox", "revoked"],
  sandbox: ["active", "suspended", "revoked"],
  active: ["suspended", "revoked"],
  suspended: ["active", "sandbox", "revoked"],
  revoked: [],
};
/** Security review items, all required before a partner can reach production (§70). */
export const SECURITY_REVIEW_ITEMS = ["business_purpose", "api_scopes", "data_requirements", "security_contact", "authentication", "webhook_security", "data_retention", "privacy", "incident_contact"] as const;

/** Public profile vocabulary (§17, §19): category and services from closed lists; location never finer than an area. */
export const SHOP_CATEGORIES = ["grocery", "bakery", "butcher", "pharmacy", "hardware", "clothing", "electronics", "restaurant", "cafe", "services", "other"] as const;
export const SHOP_SERVICES = ["credit_book", "online_payment", "delivery", "phone_orders", "whatsapp_orders"] as const;
