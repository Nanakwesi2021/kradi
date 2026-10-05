import "server-only";
import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import { getDb } from "../db/client";
import { withTimeout } from "../resilience/timeout";

let expectedMigrations: number | null = null;
function expected(): number {
  if (expectedMigrations === null) {
    const j = JSON.parse(readFileSync(path.join(process.cwd(), "drizzle", "meta", "_journal.json"), "utf8")) as { entries: unknown[] };
    expectedMigrations = j.entries.length;
  }
  return expectedMigrations;
}

export async function readiness(): Promise<{ ok: boolean; checks: { database: "ok" | "fail" | "timeout"; schema: "ok" | "behind" | "unknown" } }> {
  let database: "ok" | "fail" | "timeout" = "fail";
  let schema: "ok" | "behind" | "unknown" = "unknown";
  try {
    const db = await withTimeout(getDb(), 5_000, "db_init_timeout");
    await withTimeout(db.execute(sql`select 1`), 2_000, "db_timeout");
    database = "ok";
    try {
      const r = (await withTimeout(db.execute(sql`select count(*)::int as n from drizzle.__drizzle_migrations`), 2_000)) as unknown as { rows: { n: number }[] };
      schema = Number(r.rows[0]?.n ?? 0) >= expected() ? "ok" : "behind";
    } catch {
      schema = "unknown";
    }
  } catch (e) {
    database = e instanceof Error && e.name === "TimeoutError" ? "timeout" : "fail";
  }
  return { ok: database === "ok" && schema !== "behind", checks: { database, schema } };
}
