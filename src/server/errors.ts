import "server-only";
import type { ErrorCode } from "@/lib/errors";

const STATUS: Record<ErrorCode, number> = {
  VALIDATION: 422,
  UNAUTHENTICATED: 401,
  SESSION_EXPIRED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  DUPLICATE_CUSTOMER: 409,
  SIMILAR_CUSTOMER: 409,
  CREDIT_LIMIT_EXCEEDED: 422,
  AMOUNT_TOO_LARGE: 422,
  AMOUNT_EXCEEDS_BALANCE: 422,
  ACCOUNT_INACTIVE: 422,
  ALREADY_REVERSED: 409,
  CANNOT_REVERSE: 422,
  IDEMPOTENCY_MISMATCH: 409,
  RATE_LIMITED: 429,
  OTP_INVALID: 422,
  OTP_EXPIRED: 422,
  OTP_LOCKED: 429,
  SMS_UNAVAILABLE: 503,
  PAYMENT_UNAVAILABLE: 503,
  PAYMENT_INVALID_STATE: 409,
  /** A financial object (refund, settlement, reconciliation, exception, period) cannot make this move. */
  INVALID_STATE: 409,
  NETWORK_INVITATION_INVALID: 422,
  INSUFFICIENT_STOCK: 409,
  PAYMENT_PROVIDER_ERROR: 502,
  /** Client sync protocol outside what this server accepts (Phase 6 §52). */
  VERSION_MISMATCH: 426,
  /** High-risk admin action: prove phone possession again (Phase 7 §54). */
  REAUTH_REQUIRED: 403,
  QR_INVALID: 422,
  QR_EXPIRED: 422,
  QR_USED: 422,
  SHOP_REQUIRED: 409,
  NETWORK: 503,
  TIMEOUT: 504,
  INTERNAL: 500,
};

/** A failure the user can understand. Anything else is logged and returned as INTERNAL. */
export class AppError extends Error {
  readonly status: number;
  constructor(
    readonly code: ErrorCode,
    readonly details?: Record<string, unknown>,
  ) {
    super(code);
    this.name = "AppError";
    this.status = STATUS[code];
  }
}

export const fail = (code: ErrorCode, details?: Record<string, unknown>): never => {
  throw new AppError(code, details);
};

/** Postgres unique_violation, possibly wrapped by the driver. */
export function isUniqueViolation(e: unknown, constraint?: string): boolean {
  const err = (e as { cause?: unknown })?.cause ?? e;
  const pg = err as { code?: string; constraint?: string; message?: string };
  if (pg?.code !== "23505") return false;
  return !constraint || pg.constraint === constraint || (pg.message ?? "").includes(constraint);
}
