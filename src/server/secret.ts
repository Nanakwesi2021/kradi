import "server-only";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

let devSecret: string | undefined;

function secret(): string {
  const s = process.env.KREDI_SECRET;
  if (s && s.length >= 32) return s;
  if (process.env.NODE_ENV === "production") {
    throw new Error("KREDI_SECRET (32+ characters) is required in production.");
  }
  // Development without configuration: a per-process secret. OTP codes and QR
  // tokens issued before a restart simply stop working, which is safe.
  devSecret ??= randomBytes(32).toString("base64url");
  return devSecret;
}

export function hmac(value: string): string {
  return createHmac("sha256", secret()).update(value).digest("base64url");
}

export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("base64url");
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

const REF_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"; // no 0/O/1/I
/** Short receipt reference, e.g. "K-7F3A2Q9C". */
export function newReference(prefix: string): string {
  const b = randomBytes(8);
  let s = "";
  for (const byte of b) s += REF_ALPHABET[byte % REF_ALPHABET.length];
  return `${prefix}-${s}`;
}
