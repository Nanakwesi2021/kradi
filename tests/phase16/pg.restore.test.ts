import { describe, expect, it } from "vitest";
import { getDb } from "@/server/db/client";
import { runIntegrityChecks } from "@/server/integrity/checks";
import { readiness } from "@/server/observability/health";

/**
 * Restore verification (scripts/dr-drill.sh): against a database restored
 * from a backup, the application is ready and the full integrity monitor
 * finds nothing (balances = ledger, chains unbroken, tenancy intact).
 */
const run = process.env.PG_RESTORE_CHECK === "1" && process.env.DATABASE_URL ? describe : describe.skip;

run("restored database (PG_RESTORE_CHECK=1)", () => {
  it("is ready and passes the full integrity monitor", { timeout: 1_800_000 }, async () => {
    expect((await readiness()).ok).toBe(true);
    const db = await getDb();
    const t = performance.now();
    const r = await runIntegrityChecks(db);
    process.stdout.write(`[restore] integrity ${JSON.stringify({ ms: Math.round(performance.now() - t), ...r })}\n`);
    expect(r.checks.every((c) => !c.error)).toBe(true);
    expect(r.newFindings).toBe(0);
  });
});
