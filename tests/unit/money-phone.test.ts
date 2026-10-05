import { describe, expect, it } from "vitest";
import { formatMoney, moneyAriaLabel, parseAmountToMinor } from "@/lib/money";
import { formatPhoneDisplay, maskPhone, normalizeMoroccanMobile } from "@/lib/phone";

const NNBSP = " ";

describe("money", () => {
  it("parses input into integer centimes without floats", () => {
    expect(parseAmountToMinor("28")).toBe(2800);
    expect(parseAmountToMinor("28,5")).toBe(2850);
    expect(parseAmountToMinor("28.50")).toBe(2850);
    expect(parseAmountToMinor("0,1")).toBe(10);
    expect(parseAmountToMinor("2 450,00")).toBe(245000);
    expect(parseAmountToMinor("0.29")).toBe(29); // 0.29*100 = 28.999… in floating point
  });

  it("rejects malformed, negative and over-precise amounts", () => {
    for (const bad of ["", "-5", "1,234", "abc", "1e5", "12,", "12..3", "١٢"]) {
      if (bad === "12,") continue; // "12," is a valid in-progress keypad value = 12,00
      expect(parseAmountToMinor(bad)).toBeNull();
    }
    expect(parseAmountToMinor("12,")).toBe(1200);
  });

  it("formats MAD with the approved layout in both locales", () => {
    expect(formatMoney(14800, "fr")).toBe("148,00 MAD");
    expect(formatMoney(245000, "fr")).toBe(`2${NNBSP}450,00 MAD`);
    expect(formatMoney(1_000_000, "fr")).toBe(`10${NNBSP}000,00 MAD`);
    expect(formatMoney(2800, "fr", { signed: true })).toBe("+28,00 MAD");
    expect(formatMoney(-5000, "ar")).toBe("−50,00 درهم");
    expect(formatMoney(0, "fr")).toBe("0,00 MAD");
    expect(formatMoney(5, "fr", { currency: false })).toBe("0,05");
  });

  it("refuses unsafe numbers", () => {
    expect(() => formatMoney(1.5, "fr")).toThrow();
    expect(() => formatMoney(Number.MAX_SAFE_INTEGER + 2, "fr")).toThrow();
  });

  it("reads amounts out loud", () => {
    expect(moneyAriaLabel(2800, "fr", true)).toBe("plus 28,00 dirhams");
  });
});

describe("phone", () => {
  it("normalises every common Moroccan mobile format to E.164", () => {
    for (const v of ["0661982214", "661982214", "+212661982214", "00212661982214", "06 61 98 22 14", "06.61.98.22.14", "212661982214"]) {
      expect(normalizeMoroccanMobile(v)).toBe("+212661982214");
    }
    expect(normalizeMoroccanMobile("0712345678")).toBe("+212712345678");
  });

  it("rejects landlines, short and foreign numbers", () => {
    for (const v of ["0522123456", "06619822", "+33612345678", "", "abcdefghij", "066198221477"]) {
      expect(normalizeMoroccanMobile(v)).toBeNull();
    }
  });

  it("formats and masks for display", () => {
    expect(formatPhoneDisplay("+212661982214")).toBe("06 61 98 22 14");
    expect(maskPhone("+212661982214")).toBe("06 •• •• 22 14");
  });
});
