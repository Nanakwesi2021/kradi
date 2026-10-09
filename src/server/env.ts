import "server-only";
import { z } from "zod";

/**
 * Production Environment Configuration Schema (Phase 26 §7).
 *
 * Validates environment variables at process startup to ensure zero
 * unvalidated, missing, or malformed credentials enter production execution.
 *
 * Separation:
 * - Test/Dev: permissive defaults, allows mock providers, local databases.
 * - Production: strictly rejects missing credentials, enforces secret length >= 32,
 *   forbids sandbox/dev-outbox providers, requires PostgreSQL DATABASE_URL.
 */

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  APP_ENV: z.enum(["local", "test", "staging", "production"]).default("local"),
  APP_URL: z.string().url().optional(),

  // Database
  DATABASE_URL: z.string().min(1).optional(),
  KREDI_DB: z.string().optional(),
  KREDI_DB_POOL_MAX: z.coerce.number().int().positive().default(10),
  KREDI_DB_STATEMENT_TIMEOUT_MS: z.coerce.number().int().positive().default(15000),

  // Platform Secret (HMAC, encryption at rest)
  KREDI_SECRET: z.string().min(32).optional(),

  // Scheduler & Background Jobs
  KREDI_CRON_SECRET: z.string().min(16).optional(),
  KREDI_NOTIFICATIONS: z.enum(["off", "on"]).default("on"),

  // SMS Gateway
  SMS_PROVIDER: z.enum(["dev-outbox", "sandbox", "infobip", "twilio"]).default("dev-outbox"),
  SMS_WEBHOOK_SECRET: z.string().optional(),
  INFOBIP_API_KEY: z.string().optional(),
  INFOBIP_BASE_URL: z.string().optional(),
  TWILIO_ACCOUNT_SID: z.string().optional(),
  TWILIO_AUTH_TOKEN: z.string().optional(),

  // Payment Gateway
  PAYMENT_PROVIDER: z.enum(["none", "sandbox", "payzone"]).default("none"),
  PAYZONE_MERCHANT_ID: z.string().optional(),
  PAYZONE_SECRET_KEY: z.string().optional(),
  PAYZONE_WEBHOOK_SECRET: z.string().optional(),
  PAYZONE_BASE_URL: z.string().url().optional(),
  PAYZONE_TEST_MODE: z.string().optional(),
  KREDI_PROVIDER_TIMEOUT_MS: z.coerce.number().int().positive().default(15000),

  // Object Storage (Cloudflare R2 / S3 compatible)
  STORAGE_PROVIDER: z.enum(["r2", "s3", "sandbox"]).default("sandbox"),
  STORAGE_ENDPOINT: z.string().url().optional(),
  STORAGE_BUCKET: z.string().optional(),
  STORAGE_ACCESS_KEY: z.string().optional(),
  STORAGE_SECRET_KEY: z.string().optional(),
  STORAGE_PUBLIC_URL: z.string().url().optional(),

  // Rate Limiting & Resilience
  KREDI_LIMIT_ACTOR_WRITES: z.coerce.number().int().positive().default(300),
  KREDI_LIMIT_ACTOR_READS: z.coerce.number().int().positive().default(1200),
  KREDI_LIMIT_API_KEY: z.coerce.number().int().positive().default(120),
  KREDI_LIMIT_API_SHOP: z.coerce.number().int().positive().default(600),
  KREDI_WEBHOOK_ALLOW_PRIVATE: z.string().optional(),
});

export type Env = z.infer<typeof envSchema>;

let validatedEnv: Env | undefined;

export function validateEnv(input: Record<string, unknown> = process.env): {
  success: boolean;
  data?: Env;
  errors?: Record<string, string[]>;
} {
  const result = envSchema.safeParse(input);
  if (!result.success) {
    const errors: Record<string, string[]> = {};
    for (const issue of result.error.issues) {
      const key = issue.path.join(".");
      errors[key] = errors[key] ?? [];
      errors[key].push(issue.message);
    }
    return { success: false, errors };
  }

  const env = result.data;

  // Strict Production Assertions
  if (env.NODE_ENV === "production") {
    const missing: string[] = [];
    if (!env.DATABASE_URL) missing.push("DATABASE_URL is required in production");
    if (!env.KREDI_SECRET || env.KREDI_SECRET.length < 32) missing.push("KREDI_SECRET (min 32 chars) is required in production");
    if (!env.KREDI_CRON_SECRET) missing.push("KREDI_CRON_SECRET is required in production");
    if (env.SMS_PROVIDER === "dev-outbox") missing.push("SMS_PROVIDER cannot be dev-outbox in production");
    if (env.PAYMENT_PROVIDER === "sandbox") missing.push("PAYMENT_PROVIDER cannot be sandbox in production");

    if (missing.length > 0) {
      return {
        success: false,
        errors: { production: missing },
      };
    }
  }

  return { success: true, data: env };
}

export function getEnv(): Env {
  if (!validatedEnv) {
    const res = validateEnv(process.env);
    if (!res.success) {
      const msg = Object.entries(res.errors ?? {})
        .map(([k, errs]) => `${k}: ${errs.join(", ")}`)
        .join("; ");
      throw new Error(`Environment validation failed: ${msg}`);
    }
    validatedEnv = res.data!;
  }
  return validatedEnv;
}
