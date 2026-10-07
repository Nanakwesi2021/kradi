import "server-only";
import { uuid } from "@/lib/validation";
import { AppError } from "../errors";

/** A route parameter that must be a UUID. Anything else is NOT_FOUND (same as a missing record). */
export function idParam(params: Record<string, string>, name = "id"): string {
  const r = uuid.safeParse(params[name]);
  if (!r.success) throw new AppError("NOT_FOUND");
  return r.data;
}

/** Query string helper (strings only; each domain function validates its own values). */
export function query(req: Request): Record<string, string | undefined> {
  return Object.fromEntries(new URL(req.url).searchParams.entries());
}
