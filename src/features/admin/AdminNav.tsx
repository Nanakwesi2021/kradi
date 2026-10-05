"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

/** Admin navigation; the server decides which entries exist (permissions). */
export function AdminNav({ items, label }: { items: { href: string; label: string }[]; label: string }) {
  const path = usePathname();
  return (
    <nav className="adm-nav" aria-label={label}>
      {items.map((i) => {
        const current = i.href === "/admin" ? path === "/admin" : path.startsWith(i.href);
        return (
          <Link key={i.href} href={i.href} aria-current={current ? "page" : undefined}>
            {i.label}
          </Link>
        );
      })}
    </nav>
  );
}
