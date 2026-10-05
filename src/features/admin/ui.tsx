import Link from "next/link";
import type { ReactNode } from "react";
import { Badge, type BadgeTone } from "@/components/ui/Badge";

/**
 * Admin building blocks (Phase 7 §59). Server components, no client JS:
 * tables are real <table>s on wide screens and become labelled cards on
 * phones (CSS only, via data-label), filters are plain GET forms, pages are
 * keyset cursors. Nothing loads more than one page into the browser.
 */
export interface Column<T> {
  key: string;
  label: string;
  cell: (row: T) => ReactNode;
  /** numeric / money columns align to the end */
  end?: boolean;
}

export function AdminTable<T>({ caption, columns, rows, rowKey, empty }: { caption: string; columns: Column<T>[]; rows: T[]; rowKey: (r: T) => string; empty: string }) {
  if (!rows.length) {
    return (
      <p className="card pad cap" role="status">
        {empty}
      </p>
    );
  }
  return (
    <div className="adm-table-wrap">
      <table className="adm-table">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} scope="col" className={c.end ? "end" : undefined}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={rowKey(r)}>
              {columns.map((c) => (
                <td key={c.key} data-label={c.label} className={c.end ? "end" : undefined}>
                  {c.cell(r)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Section({ title, id, actions, children }: { title: string; id: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="adm-section">
      <div className="adm-section-head">
        <h2 className="h2" id={id}>
          {title}
        </h2>
        {actions ? <div className="adm-actions">{actions}</div> : null}
      </div>
      {children}
    </section>
  );
}

export function Kpi({ label, value, hint, tone, href }: { label: string; value: ReactNode; hint?: string; tone?: BadgeTone; href?: string }) {
  const body = (
    <>
      <div className="cap">{label}</div>
      <div className={`adm-kpi-value num${tone ? ` c-${tone}` : ""}`}>{value}</div>
      {hint ? <div className="cap">{hint}</div> : null}
    </>
  );
  return href ? (
    <Link href={href} className="card pad adm-kpi">
      {body}
    </Link>
  ) : (
    <div className="card pad adm-kpi">{body}</div>
  );
}

export function Pill({ tone, children }: { tone: BadgeTone; children: ReactNode }) {
  return <Badge tone={tone}>{children}</Badge>;
}

export interface FilterField {
  name: string;
  label: string;
  type: "text" | "select" | "date";
  value?: string;
  options?: { value: string; label: string }[];
  placeholder?: string;
}

export function FilterForm({ fields, submit, reset, resetHref, label }: { fields: FilterField[]; submit: string; reset: string; resetHref: string; label: string }) {
  return (
    <form method="get" className="card pad adm-filters" role="search" aria-label={label}>
      {fields.map((f) => (
        <label key={f.name} className="adm-filter">
          <span className="cap">{f.label}</span>
          {f.type === "select" ? (
            <select name={f.name} defaultValue={f.value ?? ""} className="adm-input">
              {f.options!.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          ) : (
            <input name={f.name} type={f.type} defaultValue={f.value ?? ""} placeholder={f.placeholder} className="adm-input" dir={f.type === "date" ? "ltr" : undefined} />
          )}
        </label>
      ))}
      <div className="adm-filter-buttons">
        <button type="submit" className="btn b-ink sm">
          {submit}
        </button>
        <Link href={resetHref} className="btn b-ghost sm">
          {reset}
        </Link>
      </div>
    </form>
  );
}

/** Keyset paging: keeps the current filters, adds the cursor. */
export function Pager({ next, params, path, label }: { next: string | null; params: Record<string, string | undefined>; path: string; label: string }) {
  if (!next) return null;
  const q = new URLSearchParams(Object.entries(params).filter(([k, v]) => v && k !== "cursor") as [string, string][]);
  q.set("cursor", next);
  return (
    <nav aria-label={label} className="adm-pager">
      <Link className="btn b-ghost sm" href={`${path}?${q}`}>
        {label}
      </Link>
    </nav>
  );
}

export function Dl({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="card pad adm-dl">
      {items.map(([k, v]) => (
        <div key={k} className="kv">
          <dt className="k">{k}</dt>
          <dd>{v ?? "—"}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Notice({ tone, children }: { tone: "warn" | "err" | "sync" | "neutral"; children: ReactNode }) {
  return (
    <p className={`banner bg-${tone} rounded`} role="status">
      {children}
    </p>
  );
}
