"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { api } from "@/client/api";
import { LinkButton } from "@/components/ui/Button";
import { Header } from "@/components/ui/Header";
import { Icon } from "@/components/ui/Icon";
import { SearchField } from "@/components/ui/Fields";
import { AccountBadge, CustomerRow } from "@/components/ui/Rows";
import { SkeletonList } from "@/components/ui/States";
import { useI18n } from "@/i18n/client";
import { formatMoney } from "@/lib/money";
import { ConfirmCreditSheet } from "./ConfirmCreditSheet";
import type { AccountView } from "./types";
import { useSync } from "@/client/offline/SyncProvider";
import { useLocalAccounts } from "@/features/offline/localAccounts";

const DEBOUNCE_MS = 200;
const toCache = (items: AccountView[]) => items.map((a) => ({ id: a.id, name: a.name, balanceMinor: a.balanceMinor, creditLimitMinor: a.creditLimitMinor, label: a.label }));

/**
 * M07: who is this for? Recent customers first, server-side indexed search
 * (never the whole list in the browser), QR scan, or create.
 * mode=credit opens the confirmation sheet; mode=payment goes to the payment keypad.
 */
export function CustomerPicker({
  mode,
  amountMinor,
  note,
  recent,
  preselected,
  canOverride,
  notifyDefault,
}: {
  mode: "credit" | "payment";
  amountMinor: number;
  note: string;
  recent: AccountView[];
  preselected: AccountView | null;
  canOverride: boolean;
  notifyDefault: boolean;
}) {
  const { t, locale } = useI18n();
  const router = useRouter();
  const [q, setQ] = useState("");
  const [results, setResults] = useState<AccountView[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<AccountView | null>(preselected);
  const seq = useRef(0);
  const sync = useSync();
  const [fromCache, setFromCache] = useState(false);
  // Customers created on this phone and not yet on the server (Phase 6 §12).
  const locals = useLocalAccounts(null).filter((a) => !q.trim() || a.name.toLowerCase().includes(q.trim().toLowerCase()));
  const { cacheCustomers, searchCachedCustomers } = sync;
  // Phase 6 §31: keep a snapshot of the customers seen here for offline search
  // (names and last known balances, labelled as such; never phone numbers).
  useEffect(() => cacheCustomers(toCache(recent)), [recent, cacheCustomers]);

  useEffect(() => {
    const query = q.trim();
    if (query.length < 2) {
      setResults(null); // eslint-disable-line react-hooks/set-state-in-effect -- reset results when the query is cleared
      return;
    }
    const id = ++seq.current;
    setLoading(true);
    const timer = setTimeout(async () => {
      const r = await api<{ items: AccountView[] }>(`/api/customers?q=${encodeURIComponent(query)}`);
      if (id !== seq.current) return;
      setLoading(false);
      if (r.ok) {
        setResults(r.data.items);
        setFromCache(false);
        setError(null);
        cacheCustomers(toCache(r.data.items));
      } else if (r.network) {
        const cached = await searchCachedCustomers(query);
        if (id !== seq.current) return;
        setResults(cached.map((c) => ({ id: c.id, name: c.name, phone: "", balanceMinor: c.balanceMinor, creditLimitMinor: c.creditLimitMinor, status: "active", label: c.label as AccountView["label"], lastPaymentAt: null })));
        setFromCache(true);
        setError(null);
      } else setError(t(`errors.${r.code}`));
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [q, t, cacheCustomers, searchCachedCustomers]);

  const pick = (a: AccountView) => {
    if (mode === "payment") router.push(`/m/customers/${a.id}/pay`);
    else setSelected(a);
  };

  const sub = (a: AccountView) =>
    `${t("picker.owes", { amount: formatMoney(a.balanceMinor, locale) })} · ${
      a.creditLimitMinor === null ? t("picker.noLimit") : t("picker.limit", { amount: formatMoney(a.creditLimitMinor, locale, { currency: false }) })
    }`;

  const rows = (list: AccountView[]) => (
    <div className="list">
      {list.map((a) => (
        <CustomerRow
          key={a.id}
          name={a.name}
          sub={sub(a)}
          right={
            a.label !== "up_to_date" ? (
              <AccountBadge label={a.label} locale={locale} />
            ) : (
              <span className="cap">
                <Icon name="chev" size={18} />
              </span>
            )
          }
          onSelect={() => pick(a)}
          locale={locale}
        />
      ))}
    </div>
  );

  const backHref = mode === "credit" ? `/m/sale?amount=${amountMinor}${note ? `&note=${encodeURIComponent(note)}` : ""}` : "/m";
  const scanHref = `/m/scan?mode=${mode}&amount=${amountMinor}${note ? `&note=${encodeURIComponent(note)}` : ""}`;
  const newHref = `/m/customers/new${mode === "credit" ? `?amount=${amountMinor}` : ""}${q.trim().length >= 2 ? `${mode === "credit" ? "&" : "?"}name=${encodeURIComponent(q.trim())}` : ""}`;

  return (
    <>
      <Header
        title={mode === "credit" ? t("picker.title", { amount: formatMoney(amountMinor, locale) }) : t("picker.paymentTitle")}
        backHref={backHref}
        backLabel={t("common.back")}
      />
      <div className="scroll" style={{ gap: 12 }}>
        <SearchField label={t("picker.search")} placeholder={t("picker.search")} value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
        <div className="row2">
          <LinkButton href={scanHref} variant="ghost" size="sm">
            <Icon name="qr" size={20} />
            {t("picker.scan")}
          </LinkButton>
          <LinkButton href={newHref} variant="ghost" size="sm">
            <Icon name="userplus" size={20} />
            {t("picker.newCustomer")}
          </LinkButton>
        </div>
        {error ? (
          <p className="banner bg-err rounded" role="alert">
            <Icon name="alert" size={20} />
            {error}
          </p>
        ) : null}
        {locals.length && mode === "credit" ? (
          <>
            <h2 className="sec">{t("offline.savedOnPhone")}</h2>
            {rows(locals)}
          </>
        ) : null}
        {q.trim().length >= 2 ? (
          <>
            <h2 className="sec" aria-live="polite">
              {t("picker.results")}
            </h2>
            {fromCache ? <p className="cap" style={{ margin: 0 }}>{t("offline.cachedList")}</p> : null}
            {loading && !results ? (
              <SkeletonList rows={3} label={t("common.loading")} />
            ) : results && results.length === 0 ? (
              <div className="card pad stack-sm">
                <p className="t2" style={{ margin: 0 }}>
                  {t("empty.noResults", { q: q.trim() })}
                </p>
                <Link className="btn b-ghost sm" href={newHref}>
                  <Icon name="userplus" size={20} />
                  {t("empty.createFromSearch", { q: q.trim() })}
                </Link>
              </div>
            ) : results ? (
              rows(results)
            ) : null}
          </>
        ) : recent.length ? (
          <>
            <h2 className="sec">{t("picker.recent")}</h2>
            {rows(recent)}
          </>
        ) : null}
      </div>
      {selected && mode === "credit" ? (
        <ConfirmCreditSheet
          account={selected}
          amountMinor={amountMinor}
          note={note}
          canOverride={canOverride}
          notifyDefault={notifyDefault}
          onClose={() => setSelected(null)}
          onChangeAmount={() => router.push(backHref)}
        />
      ) : null}
    </>
  );
}
