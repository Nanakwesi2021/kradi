/**
 * Error codes shared by server and client. The server returns
 * `{ error: { code, details? } }`; the client shows the translated
 * message `errors.<code>`. Technical details stay in server logs.
 */
export const ERROR_CODES = [
  "VALIDATION",
  "UNAUTHENTICATED",
  "SESSION_EXPIRED",
  "FORBIDDEN",
  "NOT_FOUND",
  "CONFLICT",
  "DUPLICATE_CUSTOMER",
  "SIMILAR_CUSTOMER",
  "CREDIT_LIMIT_EXCEEDED",
  "AMOUNT_TOO_LARGE",
  "AMOUNT_EXCEEDS_BALANCE",
  "ACCOUNT_INACTIVE",
  "ALREADY_REVERSED",
  "CANNOT_REVERSE",
  "IDEMPOTENCY_MISMATCH",
  "RATE_LIMITED",
  "OTP_INVALID",
  "OTP_EXPIRED",
  "OTP_LOCKED",
  "SMS_UNAVAILABLE",
  "PAYMENT_UNAVAILABLE",
  "PAYMENT_INVALID_STATE",
  "INVALID_STATE",
  "NETWORK_INVITATION_INVALID",
  "INSUFFICIENT_STOCK",
  "PAYMENT_PROVIDER_ERROR",
  "VERSION_MISMATCH",
  "REAUTH_REQUIRED",
  "QR_INVALID",
  "QR_EXPIRED",
  "QR_USED",
  "SHOP_REQUIRED",
  "NETWORK",
  "TIMEOUT",
  "INTERNAL",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export interface ApiErrorBody {
  error: {
    code: ErrorCode;
    /** Safe, translated sentence for people. */
    message: string;
    /** Field-level validation failures: field path → reason key. */
    fields?: Record<string, string>;
    details?: Record<string, unknown>;
    /** Quote this to support. */
    requestId: string;
  };
}

export function isErrorCode(v: unknown): v is ErrorCode {
  return typeof v === "string" && (ERROR_CODES as readonly string[]).includes(v);
}
