"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "@/components/ui/Icon";
import { BigMoney } from "@/components/ui/Money";
import { useI18n } from "@/i18n/client";
import { LOCALE_META } from "@/i18n/config";
import { formatMoney } from "@/lib/money";
import { emptyKeypad, expression, keyFromKeyboard, press, totalMinor, type KeypadKey, type KeypadState } from "./keypadState";

const LAYOUT: KeypadKey[] = ["1", "2", "3", "back", "4", "5", "6", "+", "7", "8", "9", "C", ",", "0", "00", "="];

function minorToKeys(minor: number): KeypadKey[] {
  if (minor <= 0) return [];
  const whole = String(Math.trunc(minor / 100)).split("") as KeypadKey[];
  const c = minor % 100;
  return c ? [...whole, ",", ...(String(c).padStart(2, "0").split("") as KeypadKey[])] : whole;
}

const stateFromMinor = (minor: number): KeypadState => minorToKeys(minor).reduce(press, emptyKeypad);

export function useKeypad(initialMinor = 0) {
  const [state, setState] = useState<KeypadState>(() => stateFromMinor(initialMinor));
  const onKey = useCallback((k: KeypadKey) => setState((s) => press(s, k)), []);
  const set = useCallback((minor: number) => setState(stateFromMinor(minor)), []);
  return { state, total: totalMinor(state), press: onKey, set };
}

/** Large phone-layout keypad (Phase 1 §11.1). Physical keyboard works on desktop. */
export function Keypad({ onKey, disabled, onSubmit }: { onKey: (k: KeypadKey) => void; disabled?: boolean; onSubmit?: () => void }) {
  const { t, locale } = useI18n();
  // The decimal key shows the language's mark ("." in English, "," in French/Arabic); the value is the same.
  const decimalMark = LOCALE_META[locale].money.decimal;
  // Enter = the screen's primary action, with the amount as it stands after this render.
  const submitRef = useRef(onSubmit);
  useEffect(() => {
    submitRef.current = onSubmit;
  }, [onSubmit]);
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (disabled || e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
      if (e.key === "Enter" && e.repeat) return; // a held key never submits twice or confirms
      if (e.key === "Enter" && submitRef.current && !(target && (target.tagName === "BUTTON" || target.tagName === "A"))) {
        e.preventDefault();
        onKey("=");
        setTimeout(() => submitRef.current?.(), 0);
        return;
      }
      const k = keyFromKeyboard(e.key);
      if (k) {
        e.preventDefault();
        onKey(k);
      }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onKey, disabled]);

  const label: Partial<Record<KeypadKey, string>> = {
    back: t("sale.keyDelete"),
    "+": t("sale.keyAdd"),
    C: t("sale.keyClear"),
    "=": t("sale.keyTotal"),
  };
  return (
    <div className="kp" dir="ltr" role="group" aria-label={t("sale.amountLabel")}>
      {LAYOUT.map((k) => {
        const fn = k in label;
        return (
          <button key={k} type="button" className={`key${fn ? " fn" : " num"}`} aria-label={label[k]} onClick={() => onKey(k)} disabled={disabled}>
            {k === "back" ? <Icon name="bksp" size={26} /> : k === "," ? decimalMark : k}
          </button>
        );
      })}
    </div>
  );
}

/** Amount + running expression, announced politely to screen readers. */
export function AmountDisplay({ state, tone }: { state: KeypadState; tone?: "credit" | "pay" }) {
  const { locale } = useI18n();
  const expr = expression(state, (m) => formatMoney(m, locale, { currency: false }));
  return (
    <>
      <p className="cap num" dir="ltr" style={{ margin: 0, minHeight: 19 }}>
        {expr}
      </p>
      <div role="status" aria-live="polite">
        <BigMoney minor={totalMinor(state)} locale={locale} className={`amtbig${tone ? ` c-${tone}` : ""}`} />
      </div>
    </>
  );
}
