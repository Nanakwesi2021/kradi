import type { SyncOp } from "@/client/offline/model";
import type { TKey } from "@/i18n/translate";

/**
 * One plain sentence per refusal (Phase 6 §25): what happened, in the
 * merchant's words, without codes or ids. Anything unexpected gets the
 * generic sentence; the code stays in the admin diagnostics.
 */
const MESSAGES: Record<string, TKey> = {
  DUPLICATE_CUSTOMER: "offline.conflictDuplicateCustomer",
  SIMILAR_CUSTOMER: "offline.conflictSimilarCustomer",
  CREDIT_LIMIT_EXCEEDED: "offline.conflictLimit",
  ACCOUNT_INACTIVE: "offline.conflictInactive",
  FORBIDDEN: "offline.conflictForbidden",
  SHOP_REQUIRED: "offline.conflictForbidden",
  NOT_FOUND: "offline.conflictNotFound",
  ALREADY_REVERSED: "offline.conflictAlreadyReversed",
  CANNOT_REVERSE: "offline.conflictAlreadyReversed",
  AMOUNT_EXCEEDS_BALANCE: "offline.conflictExceedsBalance",
  AMOUNT_TOO_LARGE: "offline.conflictTooLarge",
  IDEMPOTENCY_MISMATCH: "offline.conflictMismatch",
  VALIDATION: "offline.conflictValidation",
  DEPENDENCY_CANCELLED: "offline.conflictDependency",
  DEPENDENCY_MISSING: "offline.conflictDependency",
  UNCONFIRMED_OWNER: "offline.conflictLegacy",
  INTERNAL: "offline.failedBody",
};

/** Refusals whose reason matters more than their code (Phase 7: merchant status, feature flags). */
const BY_REASON: Record<string, TKey> = {
  shop_suspended: "offline.conflictSuspended",
  merchant_restricted: "offline.conflictRestricted",
  feature_disabled: "offline.conflictFeatureOff",
};

export function conflictMessage(op: SyncOp, t: (k: TKey, v?: Record<string, string | number>) => string): string {
  const reason = op.error?.details?.reason;
  const key = (typeof reason === "string" ? BY_REASON[reason] : undefined) ?? (op.error ? MESSAGES[op.error.code] : undefined);
  return t(key ?? "offline.conflictGeneric");
}
