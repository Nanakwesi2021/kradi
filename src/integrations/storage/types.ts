import "server-only";

/**
 * Production Object Storage Boundary (Phase 26 §8).
 *
 * Provides a provider-independent abstraction for Cloudflare R2 / S3 storage:
 * - Private-by-default buckets with signed access.
 * - Server-side authorization and tenant isolation (keys scoped by tenantId).
 * - Strict content-type allowlists and file size ceilings.
 * - Randomized non-enumerable object keys.
 */

export type StorageScope =
  | "merchant_logo"
  | "product_image"
  | "kyc_document"
  | "receipt_attachment"
  | "data_export"
  | "import_batch";

export const ALLOWED_MIME_TYPES: Record<string, { ext: string; maxBytes: number }> = {
  "image/jpeg": { ext: "jpg", maxBytes: 5 * 1024 * 1024 }, // 5 MB
  "image/png": { ext: "png", maxBytes: 5 * 1024 * 1024 }, // 5 MB
  "image/webp": { ext: "webp", maxBytes: 5 * 1024 * 1024 }, // 5 MB
  "application/pdf": { ext: "pdf", maxBytes: 10 * 1024 * 1024 }, // 10 MB
  "text/csv": { ext: "csv", maxBytes: 25 * 1024 * 1024 }, // 25 MB
};

export interface PresignedUploadRequest {
  tenantId: string;
  scope: StorageScope;
  contentType: string;
  contentLength: number;
  userId: string;
}

export interface PresignedUploadResult {
  uploadUrl: string;
  objectKey: string;
  method: "PUT" | "POST";
  headers: Record<string, string>;
  expiresAt: string;
}

export interface PresignedDownloadRequest {
  tenantId: string;
  objectKey: string;
  userId: string;
  expiresInSeconds?: number;
}

export interface PresignedDownloadResult {
  downloadUrl: string;
  expiresAt: string;
}

export interface ObjectMetadata {
  objectKey: string;
  contentType: string;
  contentLength: number;
  lastModified: string;
  etag?: string;
}

export interface StorageClient {
  readonly name: string;
  readonly isSandbox: boolean;
  generatePresignedUpload(req: PresignedUploadRequest): Promise<PresignedUploadResult>;
  generatePresignedDownload(req: PresignedDownloadRequest): Promise<PresignedDownloadResult>;
  deleteObject(tenantId: string, objectKey: string): Promise<boolean>;
  headObject(tenantId: string, objectKey: string): Promise<ObjectMetadata | null>;
}
