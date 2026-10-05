import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { dictionaries, missingTranslations, translator, type TKey } from "@/i18n/translate";
import { dirOf, LOCALES, LOCALE_META, resolveLocale } from "@/i18n/config";
import { formatMoney, moneyAriaLabel, parseAmountToMinor } from "@/lib/money";
import { formatDay } from "@/lib/dates";
import { renderTemplate, TEMPLATE_IDS, TEMPLATE_VARS, TEMPLATES, TemplateError } from "@/notifications/templates";

/** Every leaf "a.b.c" → string. */
function leaves(o: unknown, prefix = ""): Map<string, string> {
  const out = new Map<string, string>();
  for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (typeof v === "string") out.set(key, v);
    else for (const [kk, vv] of leaves(v, key)) out.set(kk, vv);
  }
  return out;
}
const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe("language completeness (§49–50, §71)", () => {
  const en = leaves(dictionaries.en);
  it("English, French and Arabic have exactly the same keys, none empty, same placeholders", () => {
    for (const locale of LOCALES) {
      const d = leaves(dictionaries[locale]);
      expect([...d.keys()].sort(), locale).toEqual([...en.keys()].sort());
      for (const [k, v] of d) {
        expect(v.trim().length, `${locale}:${k}`).toBeGreaterThan(0);
        expect(placeholders(v), `${locale}:${k}`).toEqual(placeholders(en.get(k)!));
      }
    }
    expect(en.size).toBeGreaterThan(500);
  });

  it("Arabic strings are Arabic (no untranslated French or English left behind)", () => {
    const ar = leaves(dictionaries.ar);
    // Brand names, channel names and codes may stay Latin.
    const allowed = new Set(["dev.urlPh", "brand.name", "receipt.whatsapp", "receipt.sms", "cust.channelSms"]);
    const latinOnly = [...ar].filter(([k, v]) => !allowed.has(k) && v.replace(/\{\w+\}/g, "").trim() !== "" && !/[\u0600-\u06FF]/.test(v));
    expect(latinOnly).toEqual([]);
  });

  it("French and English are not copies of each other for sentences", () => {
    const fr = leaves(dictionaries.fr);
    const same = [...fr].filter(([k, v]) => v === en.get(k) && v.split(" ").length > 2);
    expect(same).toEqual([]);
  });

  it("missing keys fall back to English, then to a neutral mark — never the key or 'undefined'", () => {
    const t = translator("fr");
    expect(t("does.not.exist" as TKey)).toBe("…");
    expect(missingTranslations().some((m) => m.key === "fr:does.not.exist")).toBe(true);
    expect(translator("ar")("errors.NOT_A_CODE" as TKey)).not.toMatch(/undefined|errors\./);
  });
});

describe("no hard-coded user-facing text in the UI (§46, §49)", () => {
  // Developer-only screens (sandbox checkout, dev SMS outbox) are excluded on purpose.
  const EXCLUDE = [/src\/app\/dev\//, /SandboxCheckout\.tsx$/];
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const f of readdirSync(dir)) {
      const p = path.join(dir, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (p.endsWith(".tsx") && !EXCLUDE.some((r) => r.test(p))) files.push(p);
    }
  };
  walk("src");

  it("JSX text and string attributes (aria-label, placeholder, title, alt) come from translations", () => {
    const hits: string[] = [];
    for (const f of files) {
      let src = readFileSync(f, "utf8");
      src = src.replace(/\{\/\*[\s\S]*?\*\/\}/g, "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
      // Text between a JSX closing ">" and the next "<", outside braces.
      for (const m of src.matchAll(/>([^<>{}]+)</g)) {
        const txt = m[1]!.trim();
        if (!txt || /[;=(){}"`]|&&|\|\||=>|\bconst\b|\breturn\b|^Promise$/.test(txt)) continue;
        if (/[A-Za-zÀ-ÿ؀-ۿ]{2,}/.test(txt) && txt !== "KREDI") hits.push(`${f}: ${txt}`);
      }
      for (const m of src.matchAll(/\b(aria-label|placeholder|title|alt)="([^"]*)"/g)) {
        if (/[A-Za-zÀ-ÿ؀-ۿ]{2,}/.test(m[2]!)) hits.push(`${f}: ${m[1]}="${m[2]}"`);
      }
    }
    expect(hits).toEqual([]);
  });

  it("no component compares locale codes (centralised in i18n/config)", () => {
    const hits = files.filter((f) => /locale\s*===\s*"(ar|fr|en)"|"(ar|fr|en)"\s*===\s*locale/.test(readFileSync(f, "utf8")));
    expect(hits).toEqual([]);
  });
});

describe("language resolution and direction (§53, §8)", () => {
  it("explicit preference → session cookie → browser → English", () => {
    expect(resolveLocale({ userPreference: "ar", cookie: "fr", acceptLanguage: "en" })).toBe("ar");
    expect(resolveLocale({ cookie: "fr", acceptLanguage: "ar" })).toBe("fr");
    expect(resolveLocale({ acceptLanguage: "de-DE,ar-MA;q=0.8,fr;q=0.5" })).toBe("ar");
    expect(resolveLocale({ acceptLanguage: "de-DE" })).toBe("en");
    expect(resolveLocale({ cookie: "xx", userPreference: "zz" })).toBe("en");
    expect(LOCALES.map(dirOf)).toEqual(["ltr", "ltr", "rtl"]);
  });
});

describe("numbers and dates (§9): presentation changes, values never do", () => {
  const amounts = [0, 1, 99, 100, 245_050, 123_456_789, -5_000];
  it("each language formats its own way and parses back to the same integer", () => {
    expect(formatMoney(245_050, "en")).toBe("2,450.50 MAD");
    expect(formatMoney(245_050, "fr")).toBe("2 450,50 MAD");
    expect(formatMoney(245_050, "ar")).toBe("2 450,50 درهم");
    for (const locale of LOCALES) {
      for (const a of amounts.filter((x) => x >= 0)) expect(parseAmountToMinor(formatMoney(a, locale, { currency: false })), `${locale}:${a}`).toBe(a);
    }
    expect(moneyAriaLabel(245_050, "en")).toBe("2450.50 dirhams");
    expect(formatDay(new Date("2026-09-28T10:00:00Z"), "en", new Date("2026-10-04T10:00:00Z"))).toBe("28 Sep");
    expect(formatDay(new Date("2026-09-28T10:00:00Z"), "ar", new Date("2026-10-04T10:00:00Z"))).toBe("28 شتنبر");
    expect(LOCALE_META.ar.dates.months).toHaveLength(12);
  });
});

describe("notification templates (§32)", () => {
  it("every template exists in the three languages with exactly its declared variables", () => {
    for (const locale of LOCALES) {
      for (const id of TEMPLATE_IDS) {
        const vars = [...new Set([...TEMPLATES[locale][id].matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]))].sort();
        expect(vars, `${locale}:${id}`).toEqual([...TEMPLATE_VARS[id]].sort());
      }
    }
  });
  it("refuses to render with a missing variable", () => {
    expect(() => renderTemplate("en", "credit_added", { shopName: "X" })).toThrow(TemplateError);
    expect(renderTemplate("ar", "account_access_code", { code: "123456" })).toContain("123456");
  });
});
