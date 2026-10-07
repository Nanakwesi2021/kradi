import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { resetDbForTests, type Db } from "@/server/db/client";
import { platformAdmins, sessions, users } from "@/server/db/schema";
import type { AdminRole } from "@/server/admin/rbac";
import { sha256, randomToken } from "@/server/secret";
import { loadMerchantContext, type Actor, type MerchantContext } from "@/server/auth/context";
import { createShopForOwner, addStaff } from "@/server/domain/shops";
import { createCustomer } from "@/server/domain/customers";
import { SESSION_COOKIE } from "@/server/auth/service";

export const freshDb = () => resetDbForTests();

let phoneSeq = 10_000_000;
/** Unique valid Moroccan mobile numbers for tests. */
export const nextPhone = () => `+2126${String(phoneSeq++).padStart(8, "0")}`;

export async function actorFor(db: Db, phone = nextPhone(), name: string | null = null): Promise<Actor> {
  const [u] = await db
    .insert(users)
    .values({ phone, name })
    .onConflictDoUpdate({ target: users.phone, set: { updatedAt: new Date() } })
    .returning();
  return { userId: u!.id, phone: u!.phone, name: u!.name, locale: "fr", adminRole: null, sessionId: randomUUID(), requestId: randomUUID() };
}

export async function merchantWithShop(db: Db, shopName = "Hanout Test", defaultLimitMinor: number | null = 50_000) {
  const owner = await actorFor(db);
  await createShopForOwner(db, owner, {
    shopName,
    ownerName: "Ahmed",
    defaultCreditLimitMinor: defaultLimitMinor,
    notifyCustomers: true,
  });
  const ctx = (await loadMerchantContext(db, owner))!;
  return { owner, ctx };
}

export async function staffOf(db: Db, ownerCtx: MerchantContext, role: "staff" | "manager" = "staff") {
  const phone = nextPhone();
  await addStaff(db, ownerCtx, { name: "Karim", phone, role });
  const actor = await actorFor(db, phone);
  return (await loadMerchantContext(db, actor))!;
}

/** Test customers share names on purpose, so the similar-name warning is pre-confirmed unless asked. */
export async function customerIn(
  db: Db,
  ctx: MerchantContext,
  opts: { name?: string; phone?: string; limit?: number | null; checkSimilar?: boolean; language?: "en" | "fr" | "ar" | null } = {},
) {
  return createCustomer(db, ctx, {
    name: opts.name ?? "Hassan Benali",
    phone: opts.phone ?? nextPhone(),
    ...(opts.limit !== undefined ? { creditLimitMinor: opts.limit } : {}),
    notify: true,
    allowSimilar: !opts.checkSimilar,
    // Test customers read French unless a test says otherwise (null = no preference recorded).
    language: opts.language === null ? undefined : (opts.language ?? "fr"),
  });
}

export async function sessionCookieFor(db: Db, userId: string): Promise<string> {
  const token = randomToken(32);
  await db.insert(sessions).values({ userId, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3_600_000) });
  return `${SESSION_COOKIE}=${token}`;
}

export const op = () => randomUUID();

/** Calls a Next route handler in-process, as the browser would. */
export async function call(
  handler: (req: Request, ctx?: { params?: Promise<Record<string, string>> }) => Promise<Response>,
  opts: { method?: string; path?: string; body?: unknown; cookie?: string; origin?: string | null; params?: Record<string, string>; headers?: Record<string, string> } = {},
) {
  const headers = new Headers({ host: "kredi.test", "content-type": "application/json", ...(opts.headers ?? {}) });
  if (opts.origin !== null) headers.set("origin", opts.origin ?? "https://kredi.test");
  if (opts.cookie) headers.set("cookie", opts.cookie);
  const req = new Request(`https://kredi.test${opts.path ?? "/api/x"}`, {
    method: opts.method ?? "POST",
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const res = await handler(req, { params: Promise.resolve(opts.params ?? {}) });
  const json = (await res.json()) as Record<string, unknown> & { error?: { code: string; message?: string; details?: Record<string, unknown> } };
  return { status: res.status, json, headers: res.headers };
}

export async function userIdByPhone(db: Db, phone: string) {
  const [u] = await db.select({ id: users.id }).from(users).where(eq(users.phone, phone));
  return u?.id;
}

/** Gives a user a platform admin role (Phase 7). Legacy tests use the owner role (all permissions). */
export async function grantAdmin(db: Db, userId: string, role: AdminRole = "platform_owner") {
  await db.insert(platformAdmins).values({ userId, role, reason: "test" });
}

/** An admin with a session; `stepUp` = re-authenticated just now (high-risk actions allowed for 10 min). */
export async function adminSession(db: Db, role: AdminRole, opts: { stepUp?: boolean; createdAt?: Date } = {}) {
  const actor = await actorFor(db, nextPhone(), `Admin ${role}`);
  await grantAdmin(db, actor.userId, role);
  const token = randomToken(32);
  await db.insert(sessions).values({
    userId: actor.userId,
    tokenHash: sha256(token),
    expiresAt: new Date(Date.now() + 3_600_000),
    reauthenticatedAt: opts.stepUp ? new Date() : null,
    ...(opts.createdAt ? { createdAt: opts.createdAt } : {}),
  });
  return { actor: { ...actor, adminRole: role, reauthenticatedAt: opts.stepUp ? new Date() : null, sessionCreatedAt: opts.createdAt ?? new Date() }, cookie: `${SESSION_COOKIE}=${token}` };
}
