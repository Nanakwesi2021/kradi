import "server-only";
import { AppError } from "../errors";
import { adminCan, type AdminRole } from "./rbac";

/** Admin lists: one page at a time, never the whole table (Phase 7 §10, §59). */
export const ADMIN_PAGE = 25;

/** +212661234567 → +212 6•• ••• •67. Full number only with customer.view_pii. */
export function maskPhone(phone: string | null | undefined, role?: AdminRole | null): string {
  if (!phone) return "";
  if (role && adminCan(role, "customer.view_pii")) return phone;
  return phone.length > 6 ? `${phone.slice(0, 5)}••••••${phone.slice(-2)}` : "•••";
}

/** Human references derived from ids, so support can quote them (no new column to keep in sync). */
export const merchantRef = (id: string) => `M-${id.slice(0, 8).toUpperCase()}`;
export const accountRef = (id: string) => `A-${id.slice(0, 8).toUpperCase()}`;
export const REF_PATTERN = /^([MA])-([0-9A-F]{8})$/i;

/** Keyset cursor: (timestamp, id) of the last row, opaque to the client. */
export function encodeCursor(at: Date | string, id: string): string {
  return Buffer.from(`${typeof at === "string" ? at : at.toISOString()}|${id}`).toString("base64url");
}
export function decodeCursor(c: string | null | undefined): { at: string; id: string } | null {
  if (!c) return null;
  try {
    const [at, id] = Buffer.from(c, "base64url").toString().split("|");
    if (!at || !id || Number.isNaN(Date.parse(at)) || !/^[0-9a-f-]{36}$/.test(id)) throw new Error("bad");
    return { at, id };
  } catch {
    throw new AppError("VALIDATION", { fields: { cursor: "cursor" } });
  }
}

/** Date filter as an instant range [from 00:00, to+1 00:00) in a timezone. */
export function dayRange(from: string | undefined, to: string | undefined, timezone: string): { start?: Date; end?: Date } {
  const valid = (d?: string) => (d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : undefined);
  const f = valid(from);
  const t = valid(to);
  return { start: f ? zonedMidnight(f, timezone) : undefined, end: t ? zonedMidnight(addDays(t, 1), timezone) : undefined };
}

export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** The instant at which `day` starts in `timezone` (handles DST by measuring the offset). */
export function zonedMidnight(day: string, timezone: string): Date {
  const utc = new Date(`${day}T00:00:00Z`);
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(utc);
  const get = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  const asLocal = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"));
  const offset = asLocal - utc.getTime();
  return new Date(utc.getTime() - offset);
}

/** Today's date (YYYY-MM-DD) in a timezone. */
export function todayIn(timezone: string, now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}
