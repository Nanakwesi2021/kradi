import { describe, expect, it } from "vitest";
import { emptyKeypad, expression, press, totalMinor, type KeypadKey } from "@/features/sale/keypadState";
import { dayKey, formatDay, formatWhen } from "@/lib/dates";

const type = (keys: KeypadKey[]) => keys.reduce(press, emptyKeypad);

describe("keypad", () => {
  it("types whole dirhams and centimes as integers", () => {
    expect(totalMinor(type(["2", "8"]))).toBe(2800);
    expect(totalMinor(type(["2", "8", ",", "5"]))).toBe(2850);
    expect(totalMinor(type([",", "2", "9"]))).toBe(29);
    expect(totalMinor(type(["1", "00"]))).toBe(10000);
  });

  it("ignores a third decimal and a second comma", () => {
    expect(totalMinor(type(["1", ",", "2", "3", "4"]))).toBe(123);
    expect(totalMinor(type(["1", ",", ",", "5"]))).toBe(150);
  });

  it("caps the number of whole digits", () => {
    expect(totalMinor(type(["9", "9", "9", "9", "9", "9", "9", "9"]))).toBe(999999900);
  });

  it("adds items with + and collapses with =", () => {
    const s = type(["1", "2", "+", "8", ",", "5", "+", "7", ",", "5"]);
    expect(totalMinor(s)).toBe(2800);
    expect(expression(s, (m) => (m / 100).toFixed(2))).toBe("12.00 + 8.50 + 7.50");
    const eq = press(s, "=");
    expect(eq.terms).toHaveLength(0);
    expect(totalMinor(eq)).toBe(2800);
  });

  it("backspace walks back through the entry and into the previous term", () => {
    let s = type(["1", "2", "+", "5"]);
    s = press(s, "back");
    expect(totalMinor(s)).toBe(1200);
    s = press(s, "back");
    expect(s.terms).toHaveLength(0);
    expect(totalMinor(s)).toBe(1200);
    expect(totalMinor(press(s, "C"))).toBe(0);
  });
});

describe("dates", () => {
  const now = new Date("2026-10-04T15:00:00Z"); // 16:00 in Casablanca (UTC+1)
  it("says today / yesterday / date in the shop timezone", () => {
    expect(formatWhen("2026-10-04T13:32:00Z", "fr", now)).toBe("Aujourd’hui 14:32");
    expect(formatDay("2026-10-03T18:05:00Z", "fr", now)).toBe("Hier");
    expect(formatDay("2026-09-28T08:48:00Z", "fr", now)).toBe("28 sept.");
    expect(formatDay("2026-09-28T08:48:00Z", "ar", now)).toBe("28 شتنبر");
  });
  it("groups by local calendar day, not UTC", () => {
    expect(dayKey("2026-10-03T23:30:00Z")).toBe("2026-10-04");
  });
});
