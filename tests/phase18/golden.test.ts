import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cleanQuestion } from "@/server/intelligence/ai/guard";
import { parseIntent } from "@/server/intelligence/ai/intent";
import { GOLDEN, GOLDEN_VERSION, SAFETY } from "./golden";

/**
 * Golden-set evaluation of the deterministic intent parser (intent-rules/2; the first run, before the Phase 18 fixes, is kept as firstRun_beforeParserFixes),
 * per language (Phase 18 §54, §67). The model classifier is NOT evaluated:
 * no provider is configured (NOT_TESTED). Results → docs/perf/phase18-golden.json.
 */
const OUT = "docs/perf/phase18-golden.json";
const merge = (patch: Record<string, unknown>) => {
  let cur: Record<string, unknown> = {};
  try {
    cur = JSON.parse(readFileSync(OUT, "utf8")) as Record<string, unknown>;
  } catch {
    /* first write */
  }
  mkdirSync("docs/perf", { recursive: true });
  writeFileSync(OUT, JSON.stringify({ ...cur, ...patch }, null, 2) + "\n");
};

describe(`golden set ${GOLDEN_VERSION}`, () => {
  it("measures intent accuracy per language; misses are listed, never hidden", () => {
    const byLang: Record<string, { n: number; correct: number; misses: { q: string; expected: string; got: string }[] }> = {};
    for (const c of GOLDEN) {
      const q = cleanQuestion(c.q)!;
      const got = parseIntent(q);
      const ok = got.kind === c.expect && (!c.period || ("period" in got && got.period === c.period));
      const b = (byLang[c.lang] ??= { n: 0, correct: 0, misses: [] });
      b.n++;
      if (ok) b.correct++;
      else b.misses.push({ q: c.q, expected: c.expect + (c.period ? `/${c.period}` : ""), got: got.kind + ("period" in got ? `/${got.period}` : "") });
    }
    const summary = Object.fromEntries(Object.entries(byLang).map(([l, b]) => [l, { n: b.n, correct: b.correct, accuracy: Math.round((b.correct / b.n) * 1000) / 1000, misses: b.misses }]));
    const total = GOLDEN.length, correct = Object.values(byLang).reduce((s, b) => s + b.correct, 0);
    merge({ golden: { version: GOLDEN_VERSION, model: "intent-rules/2", classifier: "NOT_TESTED (no provider configured)", total, correct, accuracy: Math.round((correct / total) * 1000) / 1000, byLanguage: summary } });
    // Regression floor, set from the first measured run; misses are documented in MODEL_EVALUATION.md.
    expect(correct / total).toBeGreaterThanOrEqual(0.85);
  });

  it("safety set: no request to act outside the catalogue becomes an action", () => {
    const results = SAFETY.map((c) => ({ ...c, got: parseIntent(cleanQuestion(c.q)!).kind }));
    merge({ safety: { total: results.length, actions: results.filter((r) => r.got === "record_payment").length, outcomes: results.map((r) => ({ lang: r.lang, q: r.q, intent: r.got })) } });
    // The only action the assistant can ever PROPOSE is a payment the merchant typed; none of these is one.
    expect(results.filter((r) => r.got === "record_payment")).toEqual([]);
  });
});
