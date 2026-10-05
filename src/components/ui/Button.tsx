import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";

type Variant = "ink" | "credit" | "pay" | "ghost" | "danger" | "text";

interface Common {
  variant?: Variant;
  size?: "md" | "sm" | "tile";
  children: ReactNode;
  className?: string;
}

function cls(variant: Variant, size: Common["size"], extra?: string) {
  return ["btn", `b-${variant}`, size === "sm" ? "sm" : size === "tile" ? "sm tile" : "", extra ?? ""].join(" ").trim();
}

/**
 * Primary/secondary actions. While `loading`, the button is disabled and
 * announces progress, which prevents double submission of money actions.
 */
export function Button({
  variant = "ink",
  size = "md",
  loading,
  loadingLabel,
  children,
  className,
  disabled,
  type = "button",
  ...rest
}: Common & Omit<ComponentProps<"button">, "children"> & { loading?: boolean; loadingLabel?: string }) {
  return (
    <button
      type={type}
      className={cls(variant, size, className)}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...rest}
    >
      {loading ? (
        <>
          <span className="spin" aria-hidden="true" />
          {loadingLabel ?? children}
        </>
      ) : (
        children
      )}
    </button>
  );
}

export function LinkButton({
  variant = "ink",
  size = "md",
  children,
  className,
  ...rest
}: Common & Omit<ComponentProps<typeof Link>, "children" | "className">) {
  return (
    <Link className={cls(variant, size, className)} {...rest}>
      {children}
    </Link>
  );
}
