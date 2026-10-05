import "server-only";
import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";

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

/**
 * Encryption at rest for secrets the platform must use again later (a
 * merchant's webhook signing secret): AES-256-GCM with a key derived from
 * KREDI_SECRET. Format: v1.<iv>.<tag>.<ciphertext> (base64url). Rotating
 * KREDI_SECRET makes stored values undecryptable: they must be re-issued.
 */
function atRestKey(): Buffer {
  return Buffer.from(hkdfSync("sha256", secret(), "kredi", "kredi:at-rest:v1", 32));
}

export function encryptAtRest(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", atRestKey(), iv);
  const body = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return ["v1", iv.toString("base64url"), c.getAuthTag().toString("base64url"), body.toString("base64url")].join(".");
}

export function decryptAtRest(sealed: string): string {
  const [v, iv, tag, body] = sealed.split(".");
  if (v !== "v1" || !iv || !tag || !body) throw new Error("Unsupported sealed value");
  const d = createDecipheriv("aes-256-gcm", atRestKey(), Buffer.from(iv, "base64url"));
  d.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([d.update(Buffer.from(body, "base64url")), d.final()]).toString("utf8");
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
