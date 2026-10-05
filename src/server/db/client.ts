import "server-only";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import { drizzle as drizzlePg } from "drizzle-orm/node-postgres";
import type { PgDatabase, PgQueryResultHKT, PgTransaction } from "drizzle-orm/pg-core";
import type { ExtractTablesWithRelations } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "./schema";

export type Schema = typeof schema;
export type Db = PgDatabase<PgQueryResultHKT, Schema>;
export type Tx = PgTransaction<PgQueryResultHKT, Schema, ExtractTablesWithRelations<Schema>>;
/** Anything that can run queries: the root db or an open transaction. */
export type Executor = Db | Tx;

const MIGRATIONS = path.join(process.cwd(), "drizzle");

type Holder = { db?: Promise<Db> };
const g = globalThis as typeof globalThis & { __kredi?: Holder };
const holder: Holder = (g.__kredi ??= {});

/**
 * Driver selection:
 * - DATABASE_URL set → PostgreSQL via node-postgres. Migrations are applied
 *   explicitly (reviewed) with `scripts/migrate.ts`, never at request time.
 * - KREDI_DB=memory → in-memory PGlite (tests).
 * - otherwise → PGlite persisted in ./.data/pglite (local development only).
 */
async function create(): Promise<Db> {
  const url = process.env.DATABASE_URL;
  if (url) {
    return drizzlePg(createPool(url), { schema }) as unknown as Db;
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error("DATABASE_URL is required in production; embedded PGlite is for development only.");
  }
  let client: PGlite;
  if (process.env.KREDI_DB === "memory") {
    client = new PGlite();
  } else {
    const dir = path.join(process.cwd(), ".data", "pglite");
    mkdirSync(dir, { recursive: true });
    client = new PGlite(dir);
  }
  const db = drizzlePglite(client, { schema });
  await migratePglite(db, { migrationsFolder: MIGRATIONS });
  return db as unknown as Db;
}

/**
 * PostgreSQL pool (Phase 16 §11, §24). Every bound is explicit:
 * - max connections per instance (KREDI_DB_POOL_MAX, default 10): instances × max
 *   must stay below the server's max_connections (or go through PgBouncer);
 * - waiting for a free connection fails after 5 s instead of queueing forever;
 * - statement_timeout 15 s and idle_in_transaction_session_timeout 30 s on the
 *   server side, so no request or crashed worker can hold locks indefinitely
 *   (row locks on customer_accounts serialise money on one account).
 */
function createPool(url: string): Pool {
  const pool = new Pool({
    connectionString: url,
    max: Number(process.env.KREDI_DB_POOL_MAX ?? 10),
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
    application_name: "kredi",
    statement_timeout: Number(process.env.KREDI_DB_STATEMENT_TIMEOUT_MS ?? 15_000),
    idle_in_transaction_session_timeout: 30_000,
  });
  // An idle client losing its connection must not crash the process.
  pool.on("error", () => {});
  return pool;
}

export function getDb(): Promise<Db> {
  // A failed initialisation is not cached: the next request retries.
  holder.db ??= create().catch((e: unknown) => {
    holder.db = undefined;
    throw e;
  });
  return holder.db;
}

/** Tests only: start from an empty, migrated database. */
export async function resetDbForTests(): Promise<Db> {
  if (process.env.KREDI_DB !== "memory") throw new Error("resetDbForTests requires KREDI_DB=memory");
  holder.db = create();
  return holder.db;
}
