import Link from "next/link";
import type { ReactNode } from "react";
import { Icon } from "./Icon";

/** Screen header: optional back link, one title (the page's h1), up to two actions. */
export function Header({
  title,
  backHref,
  backLabel,
  actions,
  eyebrow,
}: {
  title: ReactNode;
  backHref?: string;
  /** Translated label of the back link (required with backHref). */
  backLabel?: string;
  actions?: ReactNode;
  eyebrow?: ReactNode;
}) {
  return (
    <header className={`top${backHref ? "" : " pad-start"}`}>
      {backHref ? (
        <Link className="ib" href={backHref} aria-label={backLabel}>
          <Icon name="back" />
        </Link>
      ) : null}
      {eyebrow ? (
        <div className="grow">
          <div className="cap">{eyebrow}</div>
          <h1 className="title" style={{ padding: 0 }}>
            {title}
          </h1>
        </div>
      ) : title ? (
        <h1>{title}</h1>
      ) : (
        // No empty heading: the page supplies its own h1 (e.g. the customer's name).
        <span className="grow" />
      )}
      {actions}
    </header>
  );
}
