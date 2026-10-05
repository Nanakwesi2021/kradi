import { describe, expect, it } from "vitest";
import { fr } from "@/i18n/fr";
import { ar } from "@/i18n/ar";
import { translator } from "@/i18n/translate";
import { ERROR_CODES } from "@/lib/errors";
import { can } from "@/server/auth/permissions";

function keys(o: object, p = ""): string[] {
  return Object.entries(o).flatMap(([k, v]) => (typeof v === "string" ? [`${p}${k}`] : keys(v as object, `${p}${k}.`)));
}

describe("i18n", () => {
  it("Arabic has exactly the French keys, none empty", () => {
    expect(keys(ar).sort()).toEqual(keys(fr).sort());
    for (const k of keys(ar)) expect(translator("ar")(k as never).trim()).not.toBe("");
  });

  it("every API error code has a message in both languages", () => {
    for (const code of ERROR_CODES) {
      expect(translator("fr")(`errors.${code}`)).not.toBe(`errors.${code}`);
      expect(translator("ar")(`errors.${code}`)).not.toBe(`errors.${code}`);
    }
  });

  it("interpolates variables, isolating them in Arabic so Latin names keep bidi order", () => {
    expect(translator("fr")("home.hello", { name: "Ahmed" })).toBe("Bonjour Ahmed");
    expect(translator("ar")("home.hello", { name: "Ahmed" })).toBe("مرحبا \u2068Ahmed\u2069");
  });
});

describe("permissions", () => {
  it("staff can sell and collect but cannot correct, override, change limits or see totals", () => {
    for (const p of ["sale.create", "credit.create", "payment.record", "customer.create"] as const) expect(can("staff", p)).toBe(true);
    for (const p of ["tx.reverse", "credit.overLimit", "limit.change", "totals.read", "reports.read", "staff.manage", "shop.settings"] as const)
      expect(can("staff", p)).toBe(false);
  });

  it("only the owner manages staff and shop settings", () => {
    expect(can("manager", "tx.reverse")).toBe(true);
    expect(can("manager", "staff.manage")).toBe(false);
    expect(can("owner", "staff.manage")).toBe(true);
    expect(can("owner", "shop.settings")).toBe(true);
  });
});
