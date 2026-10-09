import "server-only";
import { CloudflareR2Client } from "./r2";
import { SandboxStorageClient } from "./sandbox";
import type { StorageClient } from "./types";

let override: StorageClient | null | undefined;

export function setStorageClientForTests(client: StorageClient | null | undefined) {
  override = client;
}

export function getStorageClient(): StorageClient {
  if (override !== undefined && override !== null) {
    return override;
  }

  const provider = process.env.STORAGE_PROVIDER ?? "sandbox";

  if (provider === "r2" || provider === "s3") {
    return new CloudflareR2Client();
  }

  return new SandboxStorageClient();
}

export * from "./types";
export { SandboxStorageClient } from "./sandbox";
export { CloudflareR2Client } from "./r2";
