"use client";

import { useState } from "react";
import { api } from "@/client/api";
import { Button } from "@/components/ui/Button";
import { AccountBadge, CustomerRow } from "@/components/ui/Rows";
import { useToast } from "@/components/ui/Toast";
import { useI18n } from "@/i18n/client";
import { formatDay } from "@/lib/dates";
import type { AccountView } from "@/features/sale/types";

type Item = AccountView & { lastActivityAt: string | null };

/** Server renders the first page; "Afficher plus" fetches the next page from the API. */
export function CarnetList({ initial, nextCursor, q, filter }: { initial: Item[]; nextCursor: string | null; q: string; filter: string }) {
  const { t, locale } = useI18n();
  const toast = useToast();
  const [items, setItems] = useState(initial);
  const [next, setNext] = useState(nextCursor);
  const [loading, setLoading] = useState(false);

  const more = async () => {
    if (next === null) return;
    setLoading(true);
    const r = await api<{ items: Item[]; nextCursor: string | null }>(`/api/customers?${new URLSearchParams({ q, filter, cursor: next })}`);
    setLoading(false);
    if (!r.ok) {
      toast(t(`errors.${r.code}`), "error");
      return;
    }
    setItems((xs) => [...xs, ...r.data.items]);
    setNext(r.data.nextCursor);
  };

  return (
    <>
      <div className="list flush" style={{ borderTop: "1px solid var(--line)" }}>
        {items.map((a) => (
          <CustomerRow
            key={a.id}
            href={`/m/customers/${a.id}`}
            name={a.name}
            sub={a.lastActivityAt ? t("carnet.lastActivity", { when: formatDay(a.lastActivityAt, locale).toLowerCase() }) : t("customer.neverPaid")}
            balanceMinor={a.balanceMinor}
            right={<AccountBadge label={a.label} locale={locale} />}
            locale={locale}
          />
        ))}
      </div>
      {next !== null ? (
        <div style={{ padding: 16 }}>
          <Button variant="ghost" size="sm" loading={loading} onClick={() => void more()}>
            {t("carnet.loadMore")}
          </Button>
        </div>
      ) : null}
    </>
  );
}
