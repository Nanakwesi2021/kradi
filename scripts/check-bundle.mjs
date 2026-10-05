/**
 * Bundle budget gate (Phase 16 §42, §74). Run after `next build`:
 *   node scripts/check-bundle.mjs
 * Fails when client JavaScript grows past docs/perf/budget.json. Sizes are
 * gzip, measured from .next/static/chunks (what browsers download).
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

const budget = JSON.parse(readFileSync("docs/perf/budget.json", "utf8")).bundle;
const dir = ".next/static/chunks";
const files = [];
const walk = (d) => {
  for (const f of readdirSync(d)) {
    const p = join(d, f);
    if (statSync(p).isDirectory()) walk(p);
    else if (p.endsWith(".js") || p.endsWith(".css")) files.push(p);
  }
};
walk(dir);
const sizes = files.map((p) => ({ p, gz: gzipSync(readFileSync(p)).length }));
const totalJsKB = Math.round(sizes.filter((s) => s.p.endsWith(".js")).reduce((a, s) => a + s.gz, 0) / 1024);
const largest = sizes.sort((a, b) => b.gz - a.gz)[0];
const largestKB = Math.round(largest.gz / 1024);
const problems = [];
if (totalJsKB > budget.totalClientJsGzipKB) problems.push(`total client JS ${totalJsKB} KB gzip > budget ${budget.totalClientJsGzipKB} KB`);
if (largestKB > budget.largestChunkGzipKB) problems.push(`largest chunk ${largest.p} ${largestKB} KB gzip > budget ${budget.largestChunkGzipKB} KB`);
process.stdout.write(`${JSON.stringify({ totalJsKB, largestChunk: largest.p, largestKB, budget })}\n`);
if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}
