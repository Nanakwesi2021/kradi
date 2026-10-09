import "server-only";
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
 * Local & Staging Sandbox Storage Client.
 *
 * Implements StorageClient contract in memory for automated tests and development.
 * Never connects to external cloud buckets or leaks credentials.
 */

interface MockStoredItem {
  tenantId: string;
  scope: string;
  contentType: string;
  contentLength: number;
  uploadedAt: Date;
}

export class SandboxStorageClient implements StorageClient {
  readonly name = "sandbox";
  readonly isSandbox = true;

  private static store = new Map<string, MockStoredItem>();

  static reset() {
    this.store.clear();
  }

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
    const expiresAt = new Date(Date.now() + 900_000).toISOString(); // 15 minutes

    SandboxStorageClient.store.set(objectKey, {
      tenantId: req.tenantId,
      scope: req.scope,
      contentType: req.contentType,
      contentLength: req.contentLength,
      uploadedAt: new Date(),
    });

    return {
      uploadUrl: `https://sandbox-storage.kredi.local/upload/${objectKey}`,
      objectKey,
      method: "PUT",
      headers: {
        "Content-Type": req.contentType,
        "x-amz-meta-tenant": req.tenantId,
      },
      expiresAt,
    };
  }

  async generatePresignedDownload(req: PresignedDownloadRequest): Promise<PresignedDownloadResult> {
    // Assert tenant ownership
    if (!req.objectKey.startsWith(`${req.tenantId}/`)) {
      throw new Error("Access denied: object key does not belong to the requested tenant");
    }

    const item = SandboxStorageClient.store.get(req.objectKey);
    if (!item) {
      throw new Error("Object not found in storage");
    }

    const expiresSec = req.expiresInSeconds ?? 900;
    const expiresAt = new Date(Date.now() + expiresSec * 1000).toISOString();

    return {
      downloadUrl: `https://sandbox-storage.kredi.local/download/${req.objectKey}?token=${randomToken(16)}`,
      expiresAt,
    };
  }

  async deleteObject(tenantId: string, objectKey: string): Promise<boolean> {
    if (!objectKey.startsWith(`${tenantId}/`)) {
      return false;
    }
    return SandboxStorageClient.store.delete(objectKey);
  }

  async headObject(tenantId: string, objectKey: string): Promise<ObjectMetadata | null> {
    if (!objectKey.startsWith(`${tenantId}/`)) {
      return null;
    }
    const item = SandboxStorageClient.store.get(objectKey);
    if (!item) return null;

    return {
      objectKey,
      contentType: item.contentType,
      contentLength: item.contentLength,
      lastModified: item.uploadedAt.toISOString(),
    };
  }
}
