import { describe, expect, it } from "vitest";
import { validateEnv } from "@/server/env";
import { getStorageClient, SandboxStorageClient, ALLOWED_MIME_TYPES } from "@/integrations/storage/client";
import { JOBS } from "@/server/jobs/runner";
import { readiness } from "@/server/observability/health";
import { GET as healthRoute } from "@/app/api/health/route";
import { POST as jobRoute } from "@/app/api/internal/jobs/[job]/route";

/**
 * Phase 26: Production Infrastructure & Environment Configuration Test Suite.
 *
 * Validates:
 * - Environment variable schema validation and production enforcement gates.
 * - Multi-tenant object storage contracts, presigned URL generation, and size/mime limits.
 * - Scheduled jobs authentication, authorization, and registered job registry.
 * - Liveness and readiness health probes.
 */

describe("Phase 26: Environment Configuration & Validation Gates", () => {
  it("passes validation with safe defaults in development and test environments", () => {
    const res = validateEnv({
      NODE_ENV: "test",
      APP_ENV: "test",
    });
    expect(res.success).toBe(true);
    expect(res.data?.KREDI_DB_POOL_MAX).toBe(10);
    expect(res.data?.KREDI_PROVIDER_TIMEOUT_MS).toBe(15000);
    expect(res.data?.SMS_PROVIDER).toBe("dev-outbox");
    expect(res.data?.PAYMENT_PROVIDER).toBe("none");
  });

  it("strictly enforces production requirements and rejects missing critical secrets", () => {
    // Missing DATABASE_URL and KREDI_SECRET in production
    const res = validateEnv({
      NODE_ENV: "production",
      APP_ENV: "production",
    });
    expect(res.success).toBe(false);
    expect(res.errors?.production).toBeDefined();
    expect(res.errors?.production).toContain("DATABASE_URL is required in production");
    expect(res.errors?.production).toContain("KREDI_SECRET (min 32 chars) is required in production");
    expect(res.errors?.production).toContain("KREDI_CRON_SECRET is required in production");
  });

  it("rejects insecure development providers in production", () => {
    const res = validateEnv({
      NODE_ENV: "production",
      APP_ENV: "production",
      DATABASE_URL: "postgres://user:pass@db.kredi.internal:5432/kredi_prod",
      KREDI_SECRET: "this_is_a_very_long_production_secret_32_chars_minimum",
      KREDI_CRON_SECRET: "secure_cron_secret_123456",
      SMS_PROVIDER: "dev-outbox", // Forbidden in prod
      PAYMENT_PROVIDER: "sandbox", // Forbidden in prod
    });

    expect(res.success).toBe(false);
    expect(res.errors?.production).toContain("SMS_PROVIDER cannot be dev-outbox in production");
    expect(res.errors?.production).toContain("PAYMENT_PROVIDER cannot be sandbox in production");
  });

  it("accepts a completely valid production configuration", () => {
    const res = validateEnv({
      NODE_ENV: "production",
      APP_ENV: "production",
      DATABASE_URL: "postgres://kredi_app:secret@db.kredi.internal:5432/kredi_prod",
      KREDI_SECRET: "this_is_a_very_long_production_secret_32_chars_minimum",
      KREDI_CRON_SECRET: "secure_cron_secret_123456",
      SMS_PROVIDER: "infobip",
      PAYMENT_PROVIDER: "payzone",
      STORAGE_PROVIDER: "r2",
      KREDI_DB_POOL_MAX: 20,
    });

    expect(res.success).toBe(true);
    expect(res.data?.NODE_ENV).toBe("production");
    expect(res.data?.SMS_PROVIDER).toBe("infobip");
    expect(res.data?.PAYMENT_PROVIDER).toBe("payzone");
    expect(res.data?.STORAGE_PROVIDER).toBe("r2");
    expect(res.data?.KREDI_DB_POOL_MAX).toBe(20);
  });
});

describe("Phase 26: Object Storage Boundary & Tenant Isolation", () => {
  it("generates presigned upload URL with tenant-prefixed non-enumerable key", async () => {
    const client = getStorageClient();
    const upload = await client.generatePresignedUpload({
      tenantId: "shop_01HTEST999",
      scope: "merchant_logo",
      contentType: "image/png",
      contentLength: 200 * 1024, // 200 KB
      userId: "user_123",
    });

    expect(upload.objectKey).toMatch(/^shop_01HTEST999\/merchant_logo\/[a-zA-Z0-9_-]+\.png$/);
    expect(upload.method).toBe("PUT");
    expect(upload.headers["Content-Type"]).toBe("image/png");
    expect(upload.uploadUrl).toBeTruthy();
    expect(upload.expiresAt).toBeTruthy();
  });

  it("strictly enforces file type allowlists and size limits", async () => {
    const client = getStorageClient();

    // Disallowed MIME type
    await expect(
      client.generatePresignedUpload({
        tenantId: "shop_01",
        scope: "merchant_logo",
        contentType: "application/x-executable",
        contentLength: 1024,
        userId: "user_1",
      })
    ).rejects.toThrow(/Unsupported content type/);

    // Exceeding size ceiling (image max 5MB)
    await expect(
      client.generatePresignedUpload({
        tenantId: "shop_01",
        scope: "merchant_logo",
        contentType: "image/png",
        contentLength: 10 * 1024 * 1024, // 10 MB > 5 MB
        userId: "user_1",
      })
    ).rejects.toThrow(/exceeds limit/);
  });

  it("enforces tenant isolation and rejects cross-tenant download access", async () => {
    const client = getStorageClient();

    // Tenant A uploads object
    const uploadA = await client.generatePresignedUpload({
      tenantId: "tenant_alpha",
      scope: "receipt_attachment",
      contentType: "application/pdf",
      contentLength: 50 * 1024,
      userId: "user_alpha",
    });

    // Tenant A can generate download URL
    const dlA = await client.generatePresignedDownload({
      tenantId: "tenant_alpha",
      objectKey: uploadA.objectKey,
      userId: "user_alpha",
    });
    expect(dlA.downloadUrl).toBeTruthy();

    // Tenant B attempting to access Tenant A's object is strictly denied
    await expect(
      client.generatePresignedDownload({
        tenantId: "tenant_beta",
        objectKey: uploadA.objectKey,
        userId: "user_beta",
      })
    ).rejects.toThrow(/Access denied: object key does not belong to the requested tenant/);

    // Tenant B cannot delete Tenant A's object
    const deleted = await client.deleteObject("tenant_beta", uploadA.objectKey);
    expect(deleted).toBe(false);
  });
});

describe("Phase 26: Scheduled Jobs Security & Registry", () => {
  it("registers all 7 mandatory scheduled jobs with defined cadences", () => {
    expect(JOBS.notifications).toBeDefined();
    expect(JOBS.webhooks).toBeDefined();
    expect(JOBS.intelligence).toBeDefined();
    expect(JOBS.integrity).toBeDefined();
    expect(JOBS.maintenance).toBeDefined();
    expect(JOBS.finance).toBeDefined();
    expect(JOBS.commerce).toBeDefined();

    expect(JOBS.notifications.everySec).toBe(60);
    expect(JOBS.finance.everySec).toBe(900);
    expect(JOBS.maintenance.everySec).toBe(3600);
  });

  it("rejects unauthorized access to scheduled job endpoints", async () => {
    // 1. Missing secret in environment -> 404
    const prevSecret = process.env.KREDI_CRON_SECRET;
    delete process.env.KREDI_CRON_SECRET;

    const reqNoSecret = new Request("https://kredi.ma/api/internal/jobs/notifications", {
      method: "POST",
    });
    const resNoSecret = await jobRoute(reqNoSecret, { params: Promise.resolve({ job: "notifications" }) });
    expect(resNoSecret.status).toBe(404);

    // 2. Secret set, but request has no/wrong auth header -> 403
    process.env.KREDI_CRON_SECRET = "super_secret_cron_key_123456";

    const reqBadAuth = new Request("https://kredi.ma/api/internal/jobs/notifications", {
      method: "POST",
      headers: { Authorization: "Bearer wrong_key" },
    });
    const resBadAuth = await jobRoute(reqBadAuth, { params: Promise.resolve({ job: "notifications" }) });
    expect(resBadAuth.status).toBe(403);

    // 3. Unknown job name -> 404
    const reqUnknown = new Request("https://kredi.ma/api/internal/jobs/unknown_job", {
      method: "POST",
      headers: { Authorization: "Bearer super_secret_cron_key_123456" },
    });
    const resUnknown = await jobRoute(reqUnknown, { params: Promise.resolve({ job: "unknown_job" }) });
    expect(resUnknown.status).toBe(404);

    // Restore
    if (prevSecret) process.env.KREDI_CRON_SECRET = prevSecret;
    else delete process.env.KREDI_CRON_SECRET;
  });
});

describe("Phase 26: Health Probes & Readiness Diagnostics", () => {
  it("liveness probe answers 200 without touching dependencies", async () => {
    const req = new Request("https://kredi.ma/api/health");
    const res = await healthRoute(req);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { ok: boolean } };
    expect(body.data.ok).toBe(true);
  });

  it("readiness probe evaluates database and migration schema status safely", async () => {
    const ready = await readiness();
    expect(ready.checks.database).toBe("ok");
    // Does not leak credentials or sensitive network details
    expect((ready as any).connectionString).toBeUndefined();
    expect((ready as any).password).toBeUndefined();
  });
});
