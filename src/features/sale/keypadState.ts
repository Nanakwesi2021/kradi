/**
 * Amount keypad state (Phase 1 spec §11.1). Pure and integer-only:
 * the value is held as digit strings and converted to centimes, so typing
 * "0,29" is exactly 29 centimes. "+" adds the current entry to a running sum
 * (the paper-margin calculation), "=" collapses it, "C" clears.
 */
export const MAX_WHOLE_DIGITS = 7; // 9 999 999 MAD; the shop cap is lower and enforced server-side

export interface KeypadState {
  terms: number[];
  whole: string;
  frac: string | null;
}

export type KeypadKey = "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "00" | "," | "back" | "+" | "=" | "C";

export const emptyKeypad: KeypadState = { terms: [], whole: "", frac: null };

export function entryMinor(s: Pick<KeypadState, "whole" | "frac">): number {
  return Number(s.whole || "0") * 100 + Number((s.frac ?? "").padEnd(2, "0"));
}

export function totalMinor(s: KeypadState): number {
  return s.terms.reduce((a, b) => a + b, 0) + entryMinor(s);
}

function fromMinor(minor: number): Pick<KeypadState, "whole" | "frac"> {
  const cents = minor % 100;
  return { whole: minor >= 100 ? String(Math.trunc(minor / 100)) : minor > 0 ? "0" : "", frac: cents ? String(cents).padStart(2, "0") : null };
}

function typeDigit(s: KeypadState, d: string): KeypadState {
  if (s.frac !== null) return s.frac.length >= 2 ? s : { ...s, frac: s.frac + d };
  const whole = s.whole === "0" ? d : s.whole + d;
  if (whole.length > MAX_WHOLE_DIGITS) return s;
  return { ...s, whole: whole === "0" && d === "0" ? "0" : whole };
}

export function press(s: KeypadState, key: KeypadKey): KeypadState {
  switch (key) {
    case "00":
      return typeDigit(typeDigit(s, "0"), "0");
    case ",":
      return s.frac === null ? { ...s, whole: s.whole || "0", frac: "" } : s;
    case "back":
      if (s.frac !== null) return s.frac.length > 0 ? { ...s, frac: s.frac.slice(0, -1) } : { ...s, frac: null };
      if (s.whole) return { ...s, whole: s.whole.slice(0, -1) };
      if (s.terms.length) {
        const last = s.terms[s.terms.length - 1]!;
        return { terms: s.terms.slice(0, -1), ...fromMinor(last) };
      }
      return s;
    case "+": {
      const v = entryMinor(s);
      return v > 0 ? { terms: [...s.terms, v], whole: "", frac: null } : s;
    }
    case "=": {
      const total = totalMinor(s);
      return { terms: [], ...fromMinor(total) };
    }
    case "C":
      return emptyKeypad;
    default:
      return typeDigit(s, key);
  }
}

/** Maps physical keyboard keys (desktop) to keypad keys. */
export function keyFromKeyboard(key: string): KeypadKey | null {
  if (/^[0-9]$/.test(key)) return key as KeypadKey;
  if (key === "," || key === ".") return ",";
  if (key === "Backspace") return "back";
  if (key === "+") return "+";
  if (key === "=") return "=";
  if (key === "Escape" || key === "Delete") return "C";
  return null;
}

/** "12,00 + 8,50 + 7,50" for the expression line. */
export function expression(s: KeypadState, fmt: (minor: number) => string): string {
  if (s.terms.length === 0) return "";
  const parts = s.terms.map(fmt);
  if (s.whole || s.frac !== null) parts.push(fmt(entryMinor(s)));
  return parts.join(" + ");
}
