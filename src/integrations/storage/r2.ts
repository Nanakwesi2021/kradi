import "server-only";
import { createHmac, createHash } from "node:crypto";
import { randomToken } from "@/server/secret";
import {
  ALLOWED_MIME_TYPES,
  type ObjectMetadata,
  type PresignedDownloadRequest,
  type PresignedDownloadResult,
  type PresignedUploadRequest,
  type PresignedUploadResult,
  type StorageClient,
} from "./types";

/**
 * Cloudflare R2 Object Storage Adapter (Phase 26 §8).
 *
 * Implements S3-compatible AWS SigV4 presigned URL generation for Cloudflare R2:
 * - Zero egress fees.
 * - Private-by-default buckets with signed access.
 * - Multi-tenant isolation enforced via path keys: `{tenantId}/{scope}/{token}.{ext}`.
 * - Enforces content-type allowlists and file size ceilings.
 */

export interface R2Config {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucketName: string;
  endpoint?: string;
  publicDomain?: string;
}

function hmac(key: string | Buffer, data: string): Buffer {
  return createHmac("sha256", key).update(data, "utf8").digest();
}

function sha256Hex(data: string): string {
  return createHash("sha256").update(data, "utf8").digest("hex");
}

export class CloudflareR2Client implements StorageClient {
  readonly name = "r2";
  readonly isSandbox = false;

  private readonly accountId: string;
  private readonly accessKeyId: string;
  private readonly secretAccessKey: string;
  private readonly bucketName: string;
  private readonly endpoint: string;

  constructor(config?: Partial<R2Config>) {
    this.accountId = config?.accountId ?? process.env.R2_ACCOUNT_ID ?? "";
    this.accessKeyId = config?.accessKeyId ?? process.env.R2_ACCESS_KEY_ID ?? "";
    this.secretAccessKey = config?.secretAccessKey ?? process.env.R2_SECRET_ACCESS_KEY ?? "";
    this.bucketName = config?.bucketName ?? process.env.R2_BUCKET_NAME ?? "kredi-production-storage";
    this.endpoint =
      config?.endpoint ??
      process.env.STORAGE_ENDPOINT ??
      (this.accountId ? `https://${this.accountId}.r2.cloudflarestorage.com` : "https://r2.cloudflarestorage.com");
  }

  /**
   * Generates AWS SigV4 Presigned URL for HTTP PUT upload.
   */
  async generatePresignedUpload(req: PresignedUploadRequest): Promise<PresignedUploadResult> {
    const typeMeta = ALLOWED_MIME_TYPES[req.contentType];
    if (!typeMeta) {
      throw new Error(`Unsupported content type: ${req.contentType}`);
    }
    if (req.contentLength > typeMeta.maxBytes) {
      throw new Error(`File size ${req.contentLength} bytes exceeds limit of ${typeMeta.maxBytes} bytes`);
    }

    const token = randomToken(16);
    const objectKey = `${req.tenantId}/${req.scope}/${token}.${typeMeta.ext}`;
    const expiresIn = 900; // 15 minutes
    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
    const dateStamp = amzDate.slice(0, 8);
    const region = "auto";
    const service = "s3";

    const host = new URL(this.endpoint).host;
    const path = `/${this.bucketName}/${objectKey}`;

    const credential = `${this.accessKeyId}/${dateStamp}/${region}/${service}/aws4_request`;
    const queryParams: Record<string, string> = {
      "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
      "X-Amz-Credential": credential,
      "X-Amz-Date": amzDate,
      "X-Amz-Expires": String(expiresIn),
      "X-Amz-SignedHeaders": "content-type;host",
    };

    const sortedQuery = Object.keys(queryParams)
      .sort()
      .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(queryParams[k]!)}`)
      .join("&");

    const canonicalHeaders = `content-type:${req.contentType}\nhost:${host}\n`;
    const canonicalRequest = ["PUT", path, sortedQuery, canonicalHeaders, "content-type;host", "UNSIGNED-PAYLOAD"].join("\n");

    const stringToSign = ["AWS4-HMAC-SHA256", amzDate, `${dateStamp}/${region}/${service}/aws4_request`, sha256Hex(canonicalRequest)].join("\n");

    const kDate = hmac(`AWS4${this.secretAccessKey}`, dateStamp);
    const kRegion = hmac(kDate, region);
    const kService = hmac(kRegion, service);
    const kSigning = hmac(kService, "aws4_request");
    const signature = hmac(kSigning, stringToSign).toString("hex");

    const uploadUrl = `${this.endpoint}${path}?${sortedQuery}&X-Amz-Signature=${signature}`;

    return {
      uploadUrl,
      objectKey,
      method: "PUT",
      headers: {
        "Content-Type": req.contentType,
      },
      expiresAt: new Date(now.getTime() + expiresIn * 1000).toISOString(),
    };
  }

  async generatePresignedDownload(req: PresignedDownloadRequest): Promise<PresignedDownloadResult> {
    if (!req.objectKey.startsWith(`${req.tenantId}/`)) {
      throw new Error("Access denied: object key does not belong to the requested tenant");
    }

    const expiresIn = req.expiresInSeconds ?? 900;
    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
    const dateStamp = amzDate.slice(0, 8);
    const region = "auto";
    const service = "s3";

    const host = new URL(this.endpoint).host;
    const path = `/${this.bucketName}/${req.objectKey}`;

    const credential = `${this.accessKeyId}/${dateStamp}/${region}/${service}/aws4_request`;
    const queryParams: Record<string, string> = {
      "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
      "X-Amz-Credential": credential,
      "X-Amz-Date": amzDate,
      "X-Amz-Expires": String(expiresIn),
      "X-Amz-SignedHeaders": "host",
    };

    const sortedQuery = Object.keys(queryParams)
      .sort()
      .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(queryParams[k]!)}`)
      .join("&");

    const canonicalHeaders = `host:${host}\n`;
    const canonicalRequest = ["GET", path, sortedQuery, canonicalHeaders, "host", "UNSIGNED-PAYLOAD"].join("\n");

    const stringToSign = ["AWS4-HMAC-SHA256", amzDate, `${dateStamp}/${region}/${service}/aws4_request`, sha256Hex(canonicalRequest)].join("\n");

    const kDate = hmac(`AWS4${this.secretAccessKey}`, dateStamp);
    const kRegion = hmac(kDate, region);
    const kService = hmac(kRegion, service);
    const kSigning = hmac(kService, "aws4_request");
    const signature = hmac(kSigning, stringToSign).toString("hex");

    const downloadUrl = `${this.endpoint}${path}?${sortedQuery}&X-Amz-Signature=${signature}`;

    return {
      downloadUrl,
      expiresAt: new Date(now.getTime() + expiresIn * 1000).toISOString(),
    };
  }

  async deleteObject(tenantId: string, objectKey: string): Promise<boolean> {
    if (!objectKey.startsWith(`${tenantId}/`)) {
      return false;
    }

    if (!this.accessKeyId || !this.secretAccessKey) return true;

    try {
      const res = await fetch(`${this.endpoint}/${this.bucketName}/${objectKey}`, {
        method: "DELETE",
        headers: {
          Host: new URL(this.endpoint).host,
        },
      });
      return res.ok || res.status === 404;
    } catch {
      return false;
    }
  }

  async headObject(tenantId: string, objectKey: string): Promise<ObjectMetadata | null> {
    if (!objectKey.startsWith(`${tenantId}/`)) {
      return null;
    }

    if (!this.accessKeyId || !this.secretAccessKey) return null;

    try {
      const res = await fetch(`${this.endpoint}/${this.bucketName}/${objectKey}`, {
        method: "HEAD",
        headers: {
          Host: new URL(this.endpoint).host,
        },
      });
      if (!res.ok) return null;

      return {
        objectKey,
        contentType: res.headers.get("content-type") ?? "application/octet-stream",
        contentLength: Number(res.headers.get("content-length") ?? 0),
        lastModified: res.headers.get("last-modified") ?? new Date().toISOString(),
        etag: res.headers.get("etag") ?? undefined,
      };
    } catch {
      return null;
    }
  }
}
