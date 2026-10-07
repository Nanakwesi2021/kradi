"use client";

import { useState } from "react";
import { newOperationId } from "@/client/api";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { ChipGroup, Switch, TextField } from "@/components/ui/Fields";
import { Money } from "@/components/ui/Money";
import { Sheet } from "@/components/ui/Sheet";
import { useI18n } from "@/i18n/client";
import type { TKey } from "@/i18n/translate";
import { formatQty, parseQty, useAction } from "./shared";
import { formatWhen } from "@/lib/dates";

export interface SaleView {
  id: string;
  receiptNumber: string;
  status: string;
  createdAt: string;
  totalMinor: number;
  discountMinor: number;
  taxMinor: number;
  cashMinor: number;
  creditMinor: number;
  returnedMinor: number;
  customer: string | null;
  lines: { id: string; name: string; unit: string; qtyMilli: number; unitPriceMinor: number; discountMinor: number; lineTotalMinor: number; returnedQtyMilli: number; priceSource: string }[];
  returns: { id: string; totalMinor: number; creditReducedMinor: number; cashRefundedMinor: number; reason: string; createdAt: string }[];
}

const REASONS = ["customer_changed_mind", "wrong_item", "damaged", "expired", "other"] as const;

/**
 * A sale and its returns (§43–§44). A return gives back to the customer's
 * debt first (posted by the ledger, never here), the rest in cash; the screen
 * shows the split the server decided.
 */
export function SaleDetail({ sale, canReturn, cashSessionId }: { sale: SaleView; canReturn: boolean; cashSessionId: string | null }) {
  const { t, locale } = useI18n();
  const { run, busy } = useAction();
  const [open, setOpen] = useState(false);
  const [qty, setQty] = useState<Record<string, string>>({});
  const [reason, setReason] = useState<(typeof REASONS)[number]>("customer_changed_mind");
  const [restock, setRestock] = useState(true);
  // One id per return attempt: a retry of the same attempt is applied once; a new return gets a new id.
  const [op, setOp] = useState(() => newOperationId());
  const returnable = (sale.status === "completed" || sale.status === "partially_returned") && canReturn;

  return (
    <div className="stack-sm" style={{ gap: 14 }}>
      <section className="card pad stack-sm">
        <div className="between">
          <span className="t1">
            <bdi dir="ltr">{sale.receiptNumber}</bdi>
          </span>
          <Badge tone={sale.status === "completed" ? "pay" : sale.status === "cancelled" ? "neutral" : "warn"}>{t(`com.ss_${sale.status}` as TKey)}</Badge>
        </div>
        <div className="cap">{formatWhen(sale.createdAt, locale)}</div>
        {sale.customer ? <div className="t2">{sale.customer}</div> : null}
        {sale.lines.map((l) => (
          <div key={l.id} className="between">
            <span>
              {l.name} · {formatQty(l.qtyMilli, l.unit, locale, t)}
              {l.returnedQtyMilli ? <span className="cap"> ({t("com.returnedQty")} {formatQty(l.returnedQtyMilli, l.unit, locale, t)})</span> : null}
              {l.priceSource === "manual" || l.priceSource === "device_offline" ? <span className="cap"> · {t(`com.ps_${l.priceSource}` as TKey)}</span> : null}
            </span>
            <Money minor={l.lineTotalMinor} locale={locale} />
          </div>
        ))}
        {sale.discountMinor ? (
          <div className="between cap">
            <span>{t("com.discount")}</span>
            <Money minor={sale.discountMinor} locale={locale} sign="-" />
          </div>
        ) : null}
        <div className="between t1">
          <span>{t("com.total")}</span>
          <Money minor={sale.totalMinor} locale={locale} />
        </div>
        {sale.cashMinor ? (
          <div className="between">
            <span>{t("com.paidCash")}</span>
            <Money minor={sale.cashMinor} locale={locale} />
          </div>
        ) : null}
        {sale.creditMinor ? (
          <div className="between">
            <span>{t("com.onCredit")}</span>
            <Money minor={sale.creditMinor} locale={locale} />
          </div>
        ) : null}
      </section>
      {sale.returns.length ? (
        <section className="card pad stack-sm" aria-labelledby="rets">
          <h2 id="rets" className="t1" style={{ margin: 0 }}>{t("com.returns")}</h2>
          {sale.returns.map((r) => (
            <div key={r.id} className="stack-sm">
              <div className="between">
                <span>{t(`com.rr_${r.reason}` as TKey)}</span>
                <Money minor={r.totalMinor} locale={locale} />
              </div>
              <div className="cap">
                {r.creditReducedMinor ? <>{t("com.debtReduced")} <Money minor={r.creditReducedMinor} locale={locale} /> </> : null}
                {r.cashRefundedMinor ? <>{t("com.cashRefunded")} <Money minor={r.cashRefundedMinor} locale={locale} /></> : null}
              </div>
            </div>
          ))}
        </section>
      ) : null}
      {returnable ? <Button variant="ghost" onClick={() => setOpen(true)}>{t("com.returnItems")}</Button> : null}
      <Sheet open={open} onClose={() => setOpen(false)} labelledBy="ret" busy={busy}>
        <div className="stack-sm">
          <h2 id="ret" className="t1">{t("com.returnItems")}</h2>
          <p className="cap" style={{ margin: 0 }}>{t("com.returnHelp")}</p>
          {sale.lines
            .filter((l) => l.qtyMilli > l.returnedQtyMilli)
            .map((l) => (
              <TextField key={l.id} label={`${l.name} (${t("com.max")} ${formatQty(l.qtyMilli - l.returnedQtyMilli, l.unit, locale, t)})`} inputMode="decimal" value={qty[l.id] ?? ""} onChange={(e) => setQty({ ...qty, [l.id]: e.target.value })} />
            ))}
          <ChipGroup label={t("com.reason")} value={reason} onChange={setReason} options={REASONS.map((r) => ({ value: r, label: t(`com.rr_${r}` as TKey) }))} />
          <Switch checked={restock} onChange={setRestock} label={t("com.restock")} help={t("com.restockHelp")} />
          <Button
            loading={busy}
            disabled={!Object.values(qty).some((v) => parseQty(v))}
            onClick={async () => {
              const lines = Object.entries(qty).flatMap(([saleLineId, v]) => (parseQty(v) ? [{ saleLineId, qtyMilli: parseQty(v)! }] : []));
              if (await run(`/api/m/commerce/sales/${sale.id}/return`, { body: { operationId: op, lines, reason, restock, ...(cashSessionId ? { cashSessionId } : {}) } }, "com.returnDone")) {
                setOpen(false);
                setQty({});
                setOp(newOperationId());
              }
            }}
          >
            {t("com.confirmReturn")}
          </Button>
        </div>
      </Sheet>
    </div>
  );
}
