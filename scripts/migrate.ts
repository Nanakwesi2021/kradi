/**
 * Reviewed migration runner for PostgreSQL (production, staging, load tests).
 *
 *   DATABASE_URL=postgres://… node scripts/migrate.ts            # plan only (default)
 *   DATABASE_URL=postgres://… node scripts/migrate.ts --apply    # apply pending migrations
 *
 * Why not "migrate at boot": two instances starting together would race, and
 * a migration must be a reviewed, deliberate step (docs/DATABASE_RUNBOOK.md).
 *
 * Safety:
 * - Plans by content hash, not only by timestamp. drizzle's migrator skips any
 *   migration whose journal time is not later than the last applied one; the
 *   Phase 14 draft had exactly that defect. Such a migration is reported as
 *   OUT OF ORDER and the run stops instead of silently skipping it.
 * - Journal timestamps must be strictly increasing; every .sql file must be in
 *   the journal.
 * - A session advisory lock: two runners never apply at the same time.
 * - Everything pending is applied in ONE transaction (drizzle): all or nothing.
 * - Refuses destructive statements (DROP TABLE/COLUMN/TYPE, TRUNCATE, DELETE
 *   without WHERE) unless --allow-destructive is given after review.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { readMigrationFiles } from "drizzle-orm/migrator";

const FOLDER = path.join(process.cwd(), "drizzle");
const LOCK_KEY = 4_242_016; // arbitrary, constant: "kredi migrations"
const args = new Set(process.argv.slice(2));
const apply = args.has("--apply");
const allowDestructive = args.has("--allow-destructive");

const DESTRUCTIVE = /(\bdrop\s+(table|column|type|schema)\b|^\s*truncate\b|\bdelete\s+from\s+"?\w+"?\s*(;|$))/im;
/** Historical contract steps already reviewed and applied (Phase 7 dropped users.is_platform_admin after the expand/backfill). */
const REVIEWED_DESTRUCTIVE = new Set(["0009_phase7_admin"]);

const say = (m: string) => process.stdout.write(`${m}\n`);

function fail(msg: string): never {
  console.error(`migrate: ${msg}`);
  process.exit(1);
}

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) fail("DATABASE_URL is required");

  const journal = JSON.parse(readFileSync(path.join(FOLDER, "meta", "_journal.json"), "utf8")) as { entries: { idx: number; tag: string; when: number }[] };
  for (let i = 1; i < journal.entries.length; i++) {
    if (journal.entries[i]!.when <= journal.entries[i - 1]!.when) fail(`journal time of ${journal.entries[i]!.tag} is not after ${journal.entries[i - 1]!.tag}`);
  }
  const tags = new Set(journal.entries.map((e) => e.tag));
  for (const f of readdirSync(FOLDER).filter((f) => f.endsWith(".sql"))) if (!tags.has(f.replace(/\.sql$/, ""))) fail(`${f} is not in the journal`);

  const files = readMigrationFiles({ migrationsFolder: FOLDER });
  const client = new pg.Client({ connectionString: url, application_name: "kredi-migrate" });
  await client.connect();
  try {
    await client.query("create schema if not exists drizzle");
    await client.query("create table if not exists drizzle.__drizzle_migrations (id serial primary key, hash text not null, created_at bigint)");
    const applied = (await client.query<{ hash: string; created_at: string }>("select hash, created_at from drizzle.__drizzle_migrations")).rows;
    const appliedHashes = new Set(applied.map((r) => r.hash));
    const lastApplied = applied.reduce((m, r) => Math.max(m, Number(r.created_at)), 0);

    const pending = files.map((m, i) => ({ tag: journal.entries[i]!.tag, m })).filter((x) => !appliedHashes.has(x.m.hash));
    const outOfOrder = pending.filter((x) => x.m.folderMillis <= lastApplied);
    say(`migrate: ${applied.length} applied, ${pending.length} pending`);
    for (const x of pending) say(`  pending  ${x.tag}${x.m.folderMillis <= lastApplied ? "  ← OUT OF ORDER (would be skipped)" : ""}`);
    if (outOfOrder.length) fail("pending migration older than the last applied one: either its journal time is out of order, or a migration file was edited after being applied (never edit an applied migration; add a new one)");

    for (const x of pending) {
      const sqlText = x.m.sql.join("\n");
      if (DESTRUCTIVE.test(sqlText) && !allowDestructive && !REVIEWED_DESTRUCTIVE.has(x.tag)) fail(`${x.tag} contains a destructive statement; review it and re-run with --allow-destructive`);
    }
    if (!pending.length) return say("migrate: up to date");
    if (!apply) return say("migrate: plan only (re-run with --apply)");

    const got = (await client.query<{ ok: boolean }>("select pg_try_advisory_lock($1) as ok", [LOCK_KEY])).rows[0]?.ok;
    if (!got) fail("another migration run holds the lock");
    try {
      const pool = new pg.Pool({ connectionString: url, max: 1, application_name: "kredi-migrate" });
      const started = Date.now();
      await migrate(drizzle(pool), { migrationsFolder: FOLDER });
      await pool.end();
      const after = Number((await client.query<{ n: string }>("select count(*) as n from drizzle.__drizzle_migrations")).rows[0]!.n);
      if (after !== files.length) fail(`after apply ${after} migrations are recorded, expected ${files.length}`);
      say(`migrate: applied ${pending.length} migration(s) in ${Date.now() - started} ms`);
    } finally {
      await client.query("select pg_advisory_unlock($1)", [LOCK_KEY]);
    }
  } finally {
    await client.end();
  }
}

main().catch((e: unknown) => fail(e instanceof Error ? e.message : String(e)));
