"use client";

import { useId, type ComponentProps, type ReactNode } from "react";
import { Icon } from "./Icon";

/** Text field with a visible label, helper text and an inline error tied by aria-describedby. */
export function TextField({
  label,
  help,
  error,
  prefix,
  icon,
  multiline,
  ...input
}: {
  label: ReactNode;
  help?: ReactNode;
  error?: string | null;
  prefix?: ReactNode;
  icon?: ReactNode;
  multiline?: boolean;
} & ComponentProps<"input">) {
  const id = useId();
  const helpId = help ? `${id}-help` : undefined;
  const errId = error ? `${id}-err` : undefined;
  const describedBy = [errId, helpId].filter(Boolean).join(" ") || undefined;
  return (
    <div>
      <label className="lbl" htmlFor={id}>
        {label}
      </label>
      <div className="field" data-invalid={error ? "true" : undefined} dir={input.inputMode === "tel" || input.inputMode === "decimal" || input.inputMode === "numeric" ? "ltr" : undefined}>
        {icon}
        {prefix ? (
          <>
            <span className="prefix num">{prefix}</span>
            <span className="sep" aria-hidden="true" />
          </>
        ) : null}
        {multiline ? (
          <textarea
            id={id}
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy}
            rows={2}
            {...(input as unknown as ComponentProps<"textarea">)}
          />
        ) : (
          <input id={id} aria-invalid={error ? true : undefined} aria-describedby={describedBy} {...input} />
        )}
      </div>
      {error ? (
        <p className="field-error" id={errId}>
          <Icon name="alert" size={16} />
          {error}
        </p>
      ) : null}
      {help ? (
        <p className="cap" id={helpId} style={{ margin: "6px 0 0" }}>
          {help}
        </p>
      ) : null}
    </div>
  );
}

export function SearchField({ label, ...input }: { label: string } & ComponentProps<"input">) {
  return (
    <div className="field">
      <Icon name="search" />
      <input type="search" aria-label={label} autoComplete="off" enterKeyHint="search" {...input} />
    </div>
  );
}

export function Switch({
  checked,
  onChange,
  label,
  help,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: ReactNode;
  help?: ReactNode;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="between" style={{ alignItems: "center" }}>
      <div className="grow" id={id}>
        <div className="t1" style={{ whiteSpace: "normal" }}>
          {label}
        </div>
        {help ? <div className="cap">{help}</div> : null}
      </div>
      <button
        type="button"
        role="switch"
        className="switch"
        aria-checked={checked}
        aria-labelledby={id}
        disabled={disabled}
        onClick={() => onChange(!checked)}
      >
        <i />
      </button>
    </div>
  );
}

/** Single-choice chips (radiogroup) with arrow-key support via native buttons. */
export function ChipGroup<T extends string | number | null>({
  label,
  options,
  value,
  onChange,
  hideLabel,
}: {
  label: string;
  options: { value: T; label: ReactNode }[];
  value: T;
  onChange: (v: T) => void;
  hideLabel?: boolean;
}) {
  const id = useId();
  return (
    <div>
      <p className={hideLabel ? "sr-only" : "lbl"} id={id}>
        {label}
      </p>
      <div className="chips" role="radiogroup" aria-labelledby={id}>
        {options.map((o) => {
          const on = o.value === value;
          return (
            <button
              key={String(o.value)}
              type="button"
              role="radio"
              aria-checked={on}
              className="chip"
              onClick={() => onChange(o.value)}
            >
              {on ? <Icon name="check" size={16} stroke={2.6} /> : null}
              {o.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function Option({
  checked,
  onSelect,
  children,
  disabled,
}: {
  checked: boolean;
  onSelect: () => void;
  children: ReactNode;
  disabled?: boolean;
}) {
  return (
    <button type="button" role="radio" aria-checked={checked} className="opt" onClick={onSelect} disabled={disabled}>
      <span className="radio" aria-hidden="true" />
      {children}
    </button>
  );
}
