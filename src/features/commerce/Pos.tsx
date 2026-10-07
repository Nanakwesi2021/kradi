"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { api, deviceId, newOperationId } from "@/client/api";
import { useSync } from "@/client/offline/SyncProvider";
import { Button } from "@/components/ui/Button";
import { ChipGroup, SearchField, TextField } from "@/components/ui/Fields";
import { Icon } from "@/components/ui/Icon";
import { BigMoney, Money } from "@/components/ui/Money";
import { useToast } from "@/components/ui/Toast";
import { useI18n } from "@/i18n/client";
import type { TKey } from "@/i18n/translate";
import { parseAmountToMinor } from "@/lib/money";
import { BarcodeScanner } from "./BarcodeScanner";
import { formatQty, parseQty } from "./shared";
import { formatWhen } from "@/lib/dates";

interface Product {
  id: string;
  name: string;
  sku: string;
  unit: string;
  price: { priceMinor: number } | null;
}
interface CartLine {
  key: string;
  productId?: string;
  name: string;
  unit: string;
  qtyMilli: number;
  /** Open items only (no product): the price typed by the cashier. */
  unitPriceMinor?: number;
}
interface Quote {
  lines: { lineNo: number; name: string; unit: string; qtyMilli: number; unitPriceMinor: number; discountMinor: number; lineTotalMinor: number }[];
  subtotalMinor: number;
  discountMinor: number;
  taxMinor: number;
  totalMinor: number;
}
interface Customer {
  id: string;
  name: string;
  balanceMinor: number;
  creditLimitMinor: number | null;
}
interface Receipt {
  receiptNumber: string;
  date: string;
  customer: string | null;
  lines: { name: string; qtyMilli: number; unit: string; unitPriceMinor: number; discountMinor: number; lineTotalMinor: number }[];
  totalMinor: number;
  cashMinor: number;
  creditMinor: number;
  balanceAfterMinor: number | null;
  taxMinor: number;
}
type Tender = "cash" | "credit" | "split";

/**
 * POS (§22–§25). Three steps, one primary action each:
 *   1. cart     — search, scan or type a code; quantities; server-priced totals
 *   2. payment  — customer (optional), cash / credit / split; confirm
 *   3. receipt  — from the authoritative sale and ledger records
 * The browser never computes a price or a total: the server quote does. The
 * sale is posted once (operation id kept across retries); without network it
 * is saved on the phone and sent later through the sync queue.
 */
export function Pos({ cashSessions, canCredit }: { cashSessions: { id: string; register: string }[]; canCredit: boolean }) {
  const { t, locale } = useI18n();
  const toast = useToast();
  const sync = useSync();
  const [step, setStep] = useState<"cart" | "pay" | "done" | "queued">("cart");
  const [q, setQ] = useState("");
  const [results, setResults] = useState<Product[]>([]);
  const [scan, setScan] = useState(false);
  const [code, setCode] = useState("");
  const [cart, setCart] = useState<CartLine[]>([]);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [open, setOpen] = useState({ name: "", price: "" });
  const [customerQ, setCustomerQ] = useState("");
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [tender, setTender] = useState<Tender>("cash");
  const [cashInput, setCashInput] = useState("");
  const [session, setSession] = useState<string | null>(cashSessions[0]?.id ?? null);
  const [busy, setBusy] = useState(false);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const opId = useRef<string>(newOperationId());

  // Product search (server, bounded).
  useEffect(() => {
    const text = q.trim();
    if (text.length < 2) return;
    const h = setTimeout(async () => {
      const r = await api<Product[]>(`/api/m/commerce/products?q=${encodeURIComponent(text)}&limit=20`);
      if (r.ok) setResults(r.data);
    }, 200);
    return () => clearTimeout(h);
  }, [q]);

  // Server quote whenever the cart changes.
  const wireLines = useMemo(() => cart.map((l) => (l.productId ? { productId: l.productId, qtyMilli: l.qtyMilli } : { name: l.name, qtyMilli: l.qtyMilli, unitPriceMinor: l.unitPriceMinor })), [cart]);
  useEffect(() => {
    if (!cart.length) return;
    let live = true;
    void api<Quote>("/api/m/commerce/sales/quote", { body: { lines: wireLines } }).then((r) => {
      if (!live) return;
      if (r.ok) {
        setQuote(r.data);
        setQuoteError(null);
      } else setQuoteError(r.network ? t("com.quoteOffline") : (r.message ?? t(`errors.${r.code}` as TKey)));
    });
    return () => {
      live = false;
    };
  }, [wireLines, cart.length, t]);

  // Customer search (existing endpoint, this shop only).
  useEffect(() => {
    const text = customerQ.trim();
    if (text.length < 2) return;
    const h = setTimeout(async () => {
      const r = await api<{ items: Customer[] }>(`/api/customers?q=${encodeURIComponent(text)}`);
      if (r.ok) setCustomers(r.data.items.slice(0, 8));
    }, 200);
    return () => clearTimeout(h);
  }, [customerQ]);

  const add = useCallback((p: Product) => {
    setCart((c) => {
      const i = c.findIndex((l) => l.productId === p.id);
      if (i >= 0) return c.map((l, j) => (j === i ? { ...l, qtyMilli: l.qtyMilli + 1000 } : l));
      return [...c, { key: p.id, productId: p.id, name: p.name, unit: p.unit, qtyMilli: 1000 }];
    });
    setQ("");
    setResults([]);
  }, []);

  const lookup = useCallback(
    async (raw: string) => {
      const r = await api<Product>(`/api/m/commerce/products/lookup?code=${encodeURIComponent(raw)}`);
      if (r.ok) add(r.data);
      else toast(r.network ? t("errors.NETWORK") : t("com.codeUnknown"), "error");
    },
    [add, t, toast],
  );
  const onScanned = useCallback(
    (raw: string) => {
      setScan(false);
      void lookup(raw);
    },
    [lookup],
  );

  const total = quote && cart.length ? quote.totalMinor : 0;
  const cashMinor = tender === "cash" ? total : tender === "credit" ? 0 : Math.min(total, parseAmountToMinor(cashInput) ?? 0);
  const creditMinor = total - cashMinor;

  const reset = () => {
    setCart([]);
    setQuote(null);
    setCustomer(null);
    setTender("cash");
    setCashInput("");
    setReceipt(null);
    setStep("cart");
    opId.current = newOperationId();
  };

  const confirm = async () => {
    if (!quote) return;
    setBusy(true);
    const body = { operationId: opId.current, accountId: customer?.id, lines: wireLines, tender: { cashMinor, creditMinor, notify: true, ...(cashMinor > 0 && session ? { cashSessionId: session } : {}) }, deviceId: deviceId(), clientRecordedAt: new Date().toISOString() };
    const r = await api<{ id: string; receiptNumber: string }>("/api/m/commerce/sales", { body });
    if (r.ok) {
      const rec = await api<Receipt>(`/api/m/commerce/sales/${r.data.id}/receipt`);
      setBusy(false);
      if (rec.ok) setReceipt(rec.data);
      setStep("done");
      return;
    }
    if (r.network) {
      // The request may have reached the server: queue the SAME operation id (posted once at most).
      const queued = await sync.enqueue({
        operationId: opId.current,
        kind: "sale",
        accountId: customer?.id,
        body: { operationId: opId.current, lines: cart.map((l, i) => ({ ...wireLines[i]!, ...(l.productId ? { unitPriceMinor: quote.lines[i]?.unitPriceMinor } : {}) })), tender: { cashMinor, creditMinor, notify: true } },
        display: { amountMinor: total, customerName: customer?.name },
      });
      setBusy(false);
      if (queued) {
        setStep("queued");
        return;
      }
      toast(t("errors.NETWORK"), "error");
      return;
    }
    setBusy(false);
    toast(r.message ?? t(`errors.${r.code}` as TKey), "error");
  };

  if (step === "done" || step === "queued") {
    return (
      <div className="stack-sm" style={{ gap: 14 }}>
        <div className="card pad stack-sm" role="status" aria-live="polite">
          <Icon name="check" size={40} stroke={2.6} />
          <h2 className="t1" style={{ margin: 0 }}>{t(step === "done" ? "com.saleDone" : "com.saleQueued")}</h2>
          {step === "queued" ? <p className="t2" style={{ margin: 0 }}>{t("com.saleQueuedHelp")}</p> : null}
        </div>
        {receipt ? (
          <section className="card pad stack-sm" aria-labelledby="rcpt">
            <h2 id="rcpt" className="t1" style={{ margin: 0 }}>
              {t("com.receipt")} <bdi dir="ltr">{receipt.receiptNumber}</bdi>
            </h2>
            <div className="cap">{formatWhen(receipt.date, locale)}</div>
            {receipt.customer ? <div className="t2">{receipt.customer}</div> : null}
            {receipt.lines.map((l, i) => (
              <div key={i} className="between">
                <span>
                  {l.name} · {formatQty(l.qtyMilli, l.unit, locale, t)}
                </span>
                <Money minor={l.lineTotalMinor} locale={locale} />
              </div>
            ))}
            <div className="between t1">
              <span>{t("com.total")}</span>
              <Money minor={receipt.totalMinor} locale={locale} />
            </div>
            {receipt.taxMinor ? (
              <div className="between cap">
                <span>{t("com.taxIncluded")}</span>
                <Money minor={receipt.taxMinor} locale={locale} />
              </div>
            ) : null}
            {receipt.cashMinor ? (
              <div className="between">
                <span>{t("com.paidCash")}</span>
                <Money minor={receipt.cashMinor} locale={locale} />
              </div>
            ) : null}
            {receipt.creditMinor ? (
              <div className="between">
                <span>{t("com.onCredit")}</span>
                <Money minor={receipt.creditMinor} locale={locale} />
              </div>
            ) : null}
            {receipt.balanceAfterMinor !== null ? (
              <div className="between">
                <span>{t("com.newBalance")}</span>
                <Money minor={receipt.balanceAfterMinor} locale={locale} />
              </div>
            ) : null}
          </section>
        ) : null}
        <Button onClick={reset}>{t("com.newSale")}</Button>
      </div>
    );
  }

  if (step === "pay") {
    return (
      <div className="stack-sm" style={{ gap: 14 }}>
        <div className="card pad stack-sm">
          <div className="cap">{t("com.total")}</div>
          <BigMoney minor={total} locale={locale} />
        </div>
        <section className="card pad stack-sm" aria-labelledby="pos-cust">
          <h2 id="pos-cust" className="t1" style={{ margin: 0 }}>{t("com.customer")}</h2>
          {customer ? (
            <div className="between">
              <div>
                <div className="t1">{customer.name}</div>
                <div className="cap">
                  {t("com.currentBalance")} <Money minor={customer.balanceMinor} locale={locale} />
                </div>
              </div>
              <Button variant="text" size="sm" onClick={() => { setCustomer(null); setTender("cash"); }}>{t("com.change")}</Button>
            </div>
          ) : (
            <>
              <SearchField label={t("com.findCustomer")} placeholder={t("com.findCustomer")} value={customerQ} onChange={(e) => setCustomerQ(e.target.value)} />
              {customerQ.trim().length >= 2 ? (
                <div className="list">
                  {customers.map((c) => (
                    <button key={c.id} type="button" className="row" onClick={() => setCustomer(c)}>
                      <span className="grow t1">{c.name}</span>
                      <Money minor={c.balanceMinor} locale={locale} />
                    </button>
                  ))}
                </div>
              ) : null}
              <p className="cap" style={{ margin: 0 }}>{t("com.customerOptional")}</p>
            </>
          )}
        </section>
        <section className="card pad stack-sm" aria-labelledby="pos-pay">
          <h2 id="pos-pay" className="t1" style={{ margin: 0 }}>{t("com.payment")}</h2>
          <ChipGroup
            label={t("com.payment")}
            hideLabel
            value={tender}
            onChange={setTender}
            options={[{ value: "cash" as Tender, label: t("com.cash") }, ...(customer && canCredit ? [{ value: "credit" as Tender, label: t("com.credit") }, { value: "split" as Tender, label: t("com.split") }] : [])]}
          />
          {tender === "split" ? <TextField label={t("com.cashPart")} inputMode="decimal" value={cashInput} onChange={(e) => setCashInput(e.target.value)} help={t("com.restOnCredit")} /> : null}
          {cashMinor > 0 && cashSessions.length > 1 ? (
            <ChipGroup label={t("com.register")} value={session} onChange={setSession} options={cashSessions.map((s) => ({ value: s.id as string | null, label: s.register }))} />
          ) : null}
          <div className="between">
            <span>{t("com.cash")}</span>
            <Money minor={cashMinor} locale={locale} />
          </div>
          {creditMinor > 0 ? (
            <div className="between">
              <span>{t("com.onCredit")}</span>
              <Money minor={creditMinor} locale={locale} />
            </div>
          ) : null}
        </section>
        <Button variant={creditMinor > 0 ? "credit" : "ink"} loading={busy} disabled={!quote || (creditMinor > 0 && !customer)} onClick={() => void confirm()}>
          {t("com.confirmSale")}
        </Button>
        <Button variant="ghost" onClick={() => setStep("cart")}>{t("common.back")}</Button>
      </div>
    );
  }

  return (
    <div className="stack-sm" style={{ gap: 14 }}>
      <div className="stack-sm">
        <SearchField label={t("com.searchProduct")} placeholder={t("com.searchProduct")} value={q} onChange={(e) => { setQ(e.target.value); if (e.target.value.trim().length < 2) setResults([]); }} />
        {q.trim().length >= 2 ? (
          <div className="list" aria-live="polite">
            {results.length ? (
              results.map((p) => (
                <button key={p.id} type="button" className="row" onClick={() => add(p)} disabled={!p.price}>
                  <span className="grow">
                    <span className="t1">{p.name}</span>
                    <span className="cap"> · {p.sku}</span>
                  </span>
                  {p.price ? <Money minor={p.price.priceMinor} locale={locale} /> : <span className="cap">{t("com.noPrice")}</span>}
                </button>
              ))
            ) : (
              <div className="row cap">{t("com.noResults")}</div>
            )}
          </div>
        ) : null}
        <div className="between" style={{ gap: 8 }}>
          <form className="grow" onSubmit={(e) => { e.preventDefault(); if (code.trim()) void lookup(code.trim()); setCode(""); }}>
            <TextField label={t("com.typeCode")} value={code} onChange={(e) => setCode(e.target.value)} inputMode="text" autoComplete="off" />
          </form>
          <Button variant="ghost" size="sm" onClick={() => setScan(true)} aria-label={t("com.scan")}>
            <Icon name="qr" size={20} /> {t("com.scan")}
          </Button>
        </div>
        {scan ? <BarcodeScanner onCode={onScanned} onClose={() => setScan(false)} /> : null}
      </div>

      <section className="card pad stack-sm" aria-labelledby="pos-cart">
        <h2 id="pos-cart" className="t1" style={{ margin: 0 }}>{t("com.cart")}</h2>
        {!cart.length ? <p className="cap" style={{ margin: 0 }}>{t("com.cartEmpty")}</p> : null}
        {cart.map((l, i) => {
          const ql = quote?.lines[i];
          return (
            <div key={l.key} className="stack-sm" style={{ borderBottom: "1px solid var(--line, #eee)", paddingBottom: 8 }}>
              <div className="between">
                <span className="t1">{l.name}</span>
                {ql ? <Money minor={ql.lineTotalMinor} locale={locale} /> : null}
              </div>
              <div className="between" style={{ gap: 8 }}>
                {l.unit === "piece" || l.unit === "pack" || l.unit === "box" ? (
                  <div className="between" style={{ gap: 6 }}>
                    <Button variant="ghost" size="sm" aria-label={t("com.less")} onClick={() => setCart((c) => (l.qtyMilli <= 1000 ? c.filter((x) => x.key !== l.key) : c.map((x) => (x.key === l.key ? { ...x, qtyMilli: x.qtyMilli - 1000 } : x))))}>−</Button>
                    <span className="num" aria-live="polite">{formatQty(l.qtyMilli, l.unit, locale, t)}</span>
                    <Button variant="ghost" size="sm" aria-label={t("com.more")} onClick={() => setCart((c) => c.map((x) => (x.key === l.key ? { ...x, qtyMilli: x.qtyMilli + 1000 } : x)))}>+</Button>
                  </div>
                ) : (
                  <TextField label={t(`com.unit_${l.unit}` as TKey)} inputMode="decimal" defaultValue={String(l.qtyMilli / 1000)} onBlur={(e) => { const v = parseQty(e.target.value); if (v) setCart((c) => c.map((x) => (x.key === l.key ? { ...x, qtyMilli: v } : x))); }} />
                )}
                <Button variant="text" size="sm" onClick={() => setCart((c) => c.filter((x) => x.key !== l.key))}>{t("com.remove")}</Button>
              </div>
            </div>
          );
        })}
        <details>
          <summary className="cap">{t("com.openItem")}</summary>
          <div className="stack-sm" style={{ marginTop: 8 }}>
            <TextField label={t("com.openItemName")} value={open.name} onChange={(e) => setOpen({ ...open, name: e.target.value })} maxLength={80} />
            <TextField label={t("com.price")} inputMode="decimal" value={open.price} onChange={(e) => setOpen({ ...open, price: e.target.value })} />
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                const price = parseAmountToMinor(open.price);
                if (!open.name.trim() || !price) return;
                setCart((c) => [...c, { key: newOperationId(), name: open.name.trim(), unit: "piece", qtyMilli: 1000, unitPriceMinor: price }]);
                setOpen({ name: "", price: "" });
              }}
            >
              {t("com.addOpenItem")}
            </Button>
          </div>
        </details>
        {quoteError ? <p className="field-error" role="alert">{quoteError}</p> : null}
        {quote && cart.length ? (
          <>
            {quote.discountMinor ? (
              <div className="between cap">
                <span>{t("com.discount")}</span>
                <Money minor={quote.discountMinor} locale={locale} sign="-" />
              </div>
            ) : null}
            <div className="between t1">
              <span>{t("com.total")}</span>
              <Money minor={quote.totalMinor} locale={locale} />
            </div>
          </>
        ) : null}
      </section>
      <Button disabled={!cart.length || !quote || Boolean(quoteError)} onClick={() => setStep("pay")}>{t("com.toPayment")}</Button>
      <Link className="btn b-text" href="/m/more/commerce/sales">{t("com.salesHistory")}</Link>
    </div>
  );
}
