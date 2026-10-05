import { and, eq, isNull, sql } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import { featureFlagStates, users } from "@/server/db/schema";
import type { FlagKey } from "@/server/admin/flags";
import { updateReminderPolicy, type ReminderPolicy } from "@/server/intelligence/reminders";

/** Sets a feature flag directly (the admin path is covered by Phase 7 tests). */
export async function flag(db: Db, key: FlagKey, enabled: boolean, shopId: string | null = null) {
  const [u] = await db.insert(users).values({ phone: `+21260${Math.floor(Math.random() * 1e7).toString().padStart(7, "0")}` }).returning({ id: users.id });
  await db.delete(featureFlagStates).where(and(eq(featureFlagStates.flag, key), shopId ? eq(featureFlagStates.shopId, shopId) : isNull(featureFlagStates.shopId)));
  await db.insert(featureFlagStates).values({ flag: key, shopId, enabled, reason: "test", updatedBy: u!.id });
}

/** Moves ledger rows back in time (fixture only: the immutability trigger is disabled for this statement). */
export async function backdateLedger(db: Db, ids: string[], at: Date) {
  if (!ids.length) return;
  await db.execute(sql`alter table ledger_transactions disable trigger ledger_transactions_immutable`);
  for (const id of ids) await db.execute(sql`update ledger_transactions set created_at = ${at.toISOString()}::timestamptz, posted_at = ${at.toISOString()}::timestamptz where id = ${id}`);
  await db.execute(sql`alter table ledger_transactions enable trigger ledger_transactions_immutable`);
}

/** Reminder policy without quiet hours, so tests do not depend on the time of day they run. */
export async function policy(db: Db, shopId: string, userId: string, p: Partial<ReminderPolicy> = {}) {
  return updateReminderPolicy(db, shopId, userId, { quietStartHour: 0, quietEndHour: 0, ...p });
}

export async function count(db: Db, table: string): Promise<number> {
  const r = (await db.execute(sql.raw(`select count(*)::int n from ${table}`))) as unknown as { rows: { n: number }[] };
  return r.rows[0]!.n;
}

/** Sum of balances and ledger effects: the financial fingerprint that AI code must never change. */
export async function moneyFingerprint(db: Db) {
  const r = (await db.execute(
    sql`select (select coalesce(sum(balance_minor),0) from customer_accounts)::text b, (select coalesce(sum(effect_minor),0) from ledger_transactions)::text l, (select count(*) from ledger_transactions)::int n`,
  )) as unknown as { rows: { b: string; l: string; n: number }[] };
  return r.rows[0]!;
}
