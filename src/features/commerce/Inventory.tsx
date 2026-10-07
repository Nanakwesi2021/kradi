"use client";

import { useState } from "react";
import Link from "next/link";
import { newOperationId } from "@/client/api";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { ChipGroup, TextField } from "@/components/ui/Fields";
import { Sheet } from "@/components/ui/Sheet";
import { useI18n } from "@/i18n/client";
import type { TKey } from "@/i18n/translate";
import { formatQty, parseQty, useAction } from "./shared";

export interface StockRow {
  productId: string;
  name: string;
  sku: string;
  unit: string;
  onHandMilli: number;
  reservedMilli: number;
  availableMilli: number;
  alert: "negative" | "out" | "low" | "over" | null;
}
export interface TransferRow {
  id: string;
  status: string;
  discrepancy: boolean;
  incoming: boolean;
  createdAt: string;
  lines: { productId: string; name: string; unit: string; qtySentMilli: number }[];
}

const FILTERS = ["all", "low", "out", "negative", "over"] as const;
const ALERT_TONE = { negative: "err", out: "err", low: "warn", over: "neutral" } as const;

/**
 * Inventory (§10–§16, §47). Stock is shown from the movement history (cache).
 * Every change is a movement with a reason; counts may need a second person.
 */
export function Inventory({ rows, filter, findings, transfers, perms }: { rows: StockRow[]; filter: string; findings: { kind: string }[] | null; transfers: TransferRow[]; perms: { adjust: boolean; count: boolean; transfer: boolean; receive: boolean } }) {
  const { t, locale } = useI18n();
  const { run, busy } = useAction();
  // One operation id per adjustment sheet: a retry or double tap records the movement once.
  const [adjust, setAdjust] = useState<(StockRow & { opId: string }) | null>(null);
  const [a, setA] = useState({ type: "ADJUSTMENT" as "ADJUSTMENT" | "DAMAGE" | "LOSS", qty: "", sign: "-" as "+" | "-", reason: "" });
  const [count, setCount] = useState<{ id: string; values: Record<string, string> } | null>(null);
  const [receiving, setReceiving] = useState<TransferRow | null>(null);
  const [got, setGot] = useState<Record<string, string>>({});

  const submitCount = async () => {
    if (!count) return;
    for (const [productId, v] of Object.entries(count.values)) {
      const q = v.trim() === "" ? null : parseQty(v);
      if (q === null && v.trim() !== "0") continue;
      if (!(await run(`/api/m/commerce/counts/${count.id}`, { body: { productId, countedMilli: q ?? 0 } }))) return;
    }
    const r = await run<{ status: string }>(`/api/m/commerce/counts/${count.id}/submit`, {}, "com.countSubmitted");
    if (r) setCount(null);
  };

  return (
    <div className="stack-sm" style={{ gap: 14 }}>
      <nav className="chips" aria-label={t("com.filter")}>
        {FILTERS.map((f) => (
          <Link key={f} className="chip" aria-current={filter === f ? "page" : undefined} href={`?filter=${f}`}>
            {t(`com.filter_${f}` as TKey)}
          </Link>
        ))}
      </nav>
      {findings && findings.length ? (
        <div className="banner bg-warn rounded" role="status">
          {t("com.findings")}: {findings.length} — {[...new Set(findings.map((x) => t(`com.finding_${x.kind}` as TKey)))].join(", ")}
        </div>
      ) : null}
      {perms.count ? (
        count ? (
          <div className="banner bg-neutral rounded">{t("com.countInProgress")}</div>
        ) : (
          <Button variant="ghost" loading={busy} onClick={async () => { const c = await run<{ id: string }>("/api/m/commerce/counts", { body: {} }); if (c) setCount({ id: c.id, values: {} }); }}>
            {t("com.startCount")}
          </Button>
        )
      ) : null}
      <div className="list">
        {rows.length ? (
          rows.map((r) => (
            <div key={r.productId} className="row" style={{ alignItems: "center" }}>
              <div className="grow">
                <div className="t1">{r.name}</div>
                <div className="cap">
                  {t("com.available")} {formatQty(r.availableMilli, r.unit, locale, t)}
                  {r.reservedMilli ? <> · {t("com.reserved")} {formatQty(r.reservedMilli, r.unit, locale, t)}</> : null}
                </div>
              </div>
              {r.alert ? <Badge tone={ALERT_TONE[r.alert]}>{t(`com.alert_${r.alert}` as TKey)}</Badge> : null}
              {count ? (
                <div style={{ width: 110 }}>
                  <TextField label={t("com.counted")} inputMode="decimal" value={count.values[r.productId] ?? ""} onChange={(e) => setCount({ ...count, values: { ...count.values, [r.productId]: e.target.value } })} />
                </div>
              ) : perms.adjust ? (
                <Button variant="text" size="sm" onClick={() => setAdjust({ ...r, opId: newOperationId() })}>{t("com.adjust")}</Button>
              ) : null}
            </div>
          ))
        ) : (
          <div className="row cap">{t("com.noStock")}</div>
        )}
      </div>
      {count ? (
        <>
          <p className="cap" style={{ margin: 0 }}>{t("com.countHelp")}</p>
          <Button loading={busy} onClick={() => void submitCount()}>{t("com.submitCount")}</Button>
        </>
      ) : null}

      {transfers.length ? (
        <section className="card pad stack-sm" aria-labelledby="transfers">
          <h2 id="transfers" className="t1" style={{ margin: 0 }}>{t("com.transfers")}</h2>
          {transfers.map((tr) => (
            <div key={tr.id} className="between">
              <span>
                {t(tr.incoming ? "com.incoming" : "com.outgoing")} · {t(`com.ts_${tr.status}` as TKey)}
                {tr.discrepancy ? <> · <Badge tone="warn">{t("com.discrepancy")}</Badge></> : null}
              </span>
              {!tr.incoming && tr.status === "draft" && perms.transfer ? <Button size="sm" variant="ghost" loading={busy} onClick={() => void run(`/api/m/commerce/transfers/${tr.id}/send`, { body: {} }, "com.transferSent")}>{t("com.send")}</Button> : null}
              {tr.incoming && tr.status === "sent" && perms.receive ? <Button size="sm" variant="ghost" onClick={() => { setReceiving(tr); setGot(Object.fromEntries(tr.lines.map((l) => [l.productId, String(l.qtySentMilli / 1000)]))); }}>{t("com.receive")}</Button> : null}
            </div>
          ))}
        </section>
      ) : null}

      <Sheet open={Boolean(adjust)} onClose={() => setAdjust(null)} labelledBy="adj" busy={busy}>
        {adjust ? (
          <div className="stack-sm">
            <h2 id="adj" className="t1">{adjust.name}</h2>
            <ChipGroup label={t("com.adjustType")} value={a.type} onChange={(v) => setA({ ...a, type: v })} options={(["ADJUSTMENT", "DAMAGE", "LOSS"] as const).map((v) => ({ value: v, label: t(`com.mv_${v}` as TKey) }))} />
            {a.type === "ADJUSTMENT" ? <ChipGroup label={t("com.direction")} value={a.sign} onChange={(v) => setA({ ...a, sign: v })} options={[{ value: "+" as const, label: t("com.add") }, { value: "-" as const, label: t("com.removeQty") }]} /> : null}
            <TextField label={t(`com.unit_${adjust.unit}` as TKey)} inputMode="decimal" value={a.qty} onChange={(e) => setA({ ...a, qty: e.target.value })} />
            <TextField label={t("com.reason")} help={t("com.reasonRequired")} value={a.reason} onChange={(e) => setA({ ...a, reason: e.target.value })} maxLength={200} />
            <Button
              loading={busy}
              disabled={!parseQty(a.qty) || a.reason.trim().length < 3}
              onClick={async () => {
                const q = parseQty(a.qty)!;
                const ok = await run("/api/m/commerce/stock", { body: { productId: adjust.productId, type: a.type, qtyMilli: a.type === "ADJUSTMENT" && a.sign === "-" ? -q : q, reason: a.reason, operationId: adjust.opId } }, "com.stockSaved");
                if (ok) {
                  setAdjust(null);
                  setA({ type: "ADJUSTMENT", qty: "", sign: "-", reason: "" });
                }
              }}
            >
              {t("common.save")}
            </Button>
          </div>
        ) : null}
      </Sheet>

      <Sheet open={Boolean(receiving)} onClose={() => setReceiving(null)} labelledBy="recv" busy={busy}>
        {receiving ? (
          <div className="stack-sm">
            <h2 id="recv" className="t1">{t("com.receiveTransfer")}</h2>
            <p className="cap" style={{ margin: 0 }}>{t("com.receiveHelp")}</p>
            {receiving.lines.map((l) => (
              <TextField key={l.productId} label={`${l.name} (${formatQty(l.qtySentMilli, l.unit, locale, t)})`} inputMode="decimal" value={got[l.productId] ?? ""} onChange={(e) => setGot({ ...got, [l.productId]: e.target.value })} />
            ))}
            <Button loading={busy} onClick={async () => { if (await run(`/api/m/commerce/transfers/${receiving.id}/receive`, { body: { lines: receiving.lines.map((l) => ({ productId: l.productId, qtyMilli: parseQty(got[l.productId] ?? "0") ?? 0 })) } }, "com.transferReceived")) setReceiving(null); }}>
              {t("com.confirmReceipt")}
            </Button>
          </div>
        ) : null}
      </Sheet>
    </div>
  );
}
