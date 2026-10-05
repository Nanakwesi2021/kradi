/**
 * Name folding for customer search, identical on server, client and in the
 * migration backfill (drizzle/0005):
 * - Latin: case and accents ignored ("Hélène" = "helene").
 * - Arabic: short vowels, tatweel and hamza carriers ignored; ٱ/أ/إ/آ → ا,
 *   ى → ي, ة → ه, ؤ → و, ئ → ي ("فاطمة" = "فاطمه").
 * - Whitespace collapsed.
 */
export function foldName(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[̀-ًͯ-ٰٟـ]/g, "")
    .replace(/[ٱىة]/g, (c) => ({ ٱ: "ا", ى: "ي", ة: "ه" })[c] ?? c)
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** Bigram (Dice) similarity of two folded names, 0..1. */
export function nameSimilarity(a: string, b: string): number {
  const x = foldName(a).replace(/ /g, "");
  const y = foldName(b).replace(/ /g, "");
  if (!x || !y) return 0;
  if (x === y) return 1;
  if (x.length < 2 || y.length < 2) return 0;
  const grams = (s: string) => {
    const m = new Map<string, number>();
    for (let i = 0; i < s.length - 1; i++) {
      const g = s.slice(i, i + 2);
      m.set(g, (m.get(g) ?? 0) + 1);
    }
    return m;
  };
  const gx = grams(x);
  const gy = grams(y);
  let inter = 0;
  for (const [g, n] of gx) inter += Math.min(n, gy.get(g) ?? 0);
  return (2 * inter) / (x.length - 1 + y.length - 1);
}

/** Phase 1 spec §11.5: soft warning at ≥ 0.85, or when one full name is the other's first word ("Ahmed" vs "Ahmed Benali"). */
export const SIMILAR_NAME_THRESHOLD = 0.85;
export function namesLookAlike(a: string, b: string): boolean {
  const fa = foldName(a);
  const fb = foldName(b);
  if (!fa || !fb) return false;
  if (nameSimilarity(fa, fb) >= SIMILAR_NAME_THRESHOLD) return true;
  const [short, long] = fa.length <= fb.length ? [fa, fb] : [fb, fa];
  return short.length >= 3 && long.split(" ")[0] === short;
}
