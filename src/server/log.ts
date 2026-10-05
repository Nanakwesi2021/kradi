import "server-only";

/**
 * Structured JSON logs (one line per event) for request tracing. Errors keep
 * their stack server-side only. An error tracker (Sentry or similar) can be
 * attached in `report` without touching call sites.
 */
type Level = "info" | "warn" | "error";

const SENSITIVE_KEY_RE = /^(password|otp|code|token|secret|authorization|cookie|card|cvv|api_?key)/i;

function redact(k: string, v: unknown): unknown {
  if (SENSITIVE_KEY_RE.test(k)) return "[REDACTED]";
  if (v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Error)) {
    return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([subK, subV]) => [subK, redact(subK, subV)]));
  }
  return serialise(v);
}

function serialise(v: unknown): unknown {
  if (v instanceof Error) {
    const cause = (v as { cause?: unknown }).cause;
    return { name: v.name, message: v.message, stack: v.stack, ...(cause ? { cause: serialise(cause) } : {}) };
  }
  return v;
}

function write(level: Level, event: string, fields: Record<string, unknown>) {
  if (process.env.KREDI_DB === "memory" && level !== "error") return; // keep test output readable
  const line = JSON.stringify({ ts: new Date().toISOString(), level, event, ...Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, redact(k, v)])) });
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else process.stdout.write(`${line}\n`);
}

export const log = {
  info: (event: string, fields: Record<string, unknown> = {}) => write("info", event, fields),
  warn: (event: string, fields: Record<string, unknown> = {}) => write("warn", event, fields),
  error: (event: string, fields: Record<string, unknown> = {}) => write("error", event, fields),
};
