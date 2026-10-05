import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { BigMoney, Money } from "@/components/ui/Money";
import { formatMoney } from "@/lib/money";
import { LOCALES } from "@/i18n/config";

/** Found in Phase 6 browser QA: the on-screen amount used a fixed "," in English. */
describe("on-screen amounts use the language's decimal mark (Phase 5 §9 regression)", () => {
  const text = (html: string) => html.replace(/<[^>]+>/g, "");
  it("Money and BigMoney show exactly what the formatter produces, in every language", () => {
    for (const locale of LOCALES) {
      expect(text(renderToStaticMarkup(createElement(Money, { minor: 245_050, locale })))).toBe(formatMoney(245_050, locale));
      expect(text(renderToStaticMarkup(createElement(BigMoney, { minor: 16_000, locale })))).toBe(formatMoney(16_000, locale));
    }
    expect(text(renderToStaticMarkup(createElement(Money, { minor: 16_000, locale: "en" })))).toBe("160.00 MAD");
  });
});
