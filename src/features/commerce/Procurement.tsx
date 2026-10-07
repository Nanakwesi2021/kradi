"use client";

import { useEffect, useState } from "react";
import { api, newOperationId } from "@/client/api";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { ChipGroup, SearchField, TextField } from "@/components/ui/Fields";
import { Money } from "@/components/ui/Money";
import { Sheet } from "@/components/ui/Sheet";
import { useI18n } from "@/i18n/client";
import type { TKey } from "@/i18n/translate";
import { parseAmountToMinor } from "@/lib/money";
import { formatQty, parseQty, useAction } from "./shared";

export interface SupplierRow {
  id: string;
  name: string;
  phone: string | null;
  leadTimeDays: number | null;
}
export interface PoRow {
  id: string;
  number: string;
  status: string;
  supplier: string;
  totalMinor: number;
  approvalRequired: boolean;
  paymentStatus: string;
  lines: { productId: string; name: string; unit: string; qtyOrderedMilli: number; qtyReceivedMilli: number }[];
}

/**
 * Suppliers and purchase orders (§31–§34). Every transition is checked on the
 * server (role, four eyes above the threshold). Receiving records stock
 * movements and any difference; it never overwrites stock.
 */
export function Procurement({ suppliers, orders, perms }: { suppliers: SupplierRow[]; orders: PoRow[]; perms: { create: boolean; approve: boolean; receive: boolean } }) {
  const { t, locale } = useI18n();
  const { run, busy } = useAction();
  const [sup, setSup] = useState({ name: "", phone: "", lead: "" });
  const [draft, setDraft] = useState<{ supplierId: string; lines: { productId: string; name: string; unit: string; qty: string; cost: string }[] } | null>(null);
  const [q, setQ] = useState("");
  const [found, setFound] = useState<{ id: string; name: string; unit: string; costMinor: number | null }[]>([]);
  // One operation id per delivery being received: a retry (or double tap) records it once.
  const [receiving, setReceiving] = useState<(PoRow & { opId: string }) | null>(null);
  const [got, setGot] = useState<Record<string, string>>({});

  useEffect(() => {
    if (q.trim().length < 2) return;
    const h = setTimeout(async () => {
      const r = await api<{ id: string; name: string; unit: string; costMinor: number | null }[]>(`/api/m/commerce/products?q=${encodeURIComponent(q.trim())}&limit=10`);
      if (r.ok) setFound(r.data);
    }, 200);
    return () => clearTimeout(h);
  }, [q]);

  const act = (po: PoRow, action: string, body: Record<string, unknown> = {}) => run(`/api/m/commerce/purchase-orders/${po.id}/${action}`, { body }, `com.po_${action}_done` as TKey);

  return (
    <div className="stack-sm" style={{ gap: 14 }}>
      <section className="card pad stack-sm" aria-labelledby="po-list">
        <h2 id="po-list" className="t1" style={{ margin: 0 }}>{t("com.purchaseOrders")}</h2>
        {!orders.length ? <p className="cap" style={{ margin: 0 }}>{t("com.noPurchaseOrders")}</p> : null}
        {orders.map((po) => (
          <div key={po.id} className="stack-sm" style={{ borderBottom: "1px solid var(--line, #eee)", paddingBottom: 8 }}>
            <div className="between">
              <span className="t1">
                {po.supplier} · <bdi dir="ltr">{po.number}</bdi>
              </span>
              <Badge tone={po.status === "received" ? "pay" : po.status === "cancelled" ? "neutral" : "warn"}>{t(`com.po_${po.status}` as TKey)}</Badge>
            </div>
            <div className="between cap">
              <span>{po.approvalRequired ? t("com.needsSecondApproval") : ""}</span>
              <Money minor={po.totalMinor} locale={locale} />
            </div>
            <div className="chips">
              {po.status === "draft" && perms.create ? <Button size="sm" variant="ghost" loading={busy} onClick={() => void act(po, "submit")}>{t("com.submit")}</Button> : null}
              {po.status === "submitted" && perms.approve ? <Button size="sm" variant="ghost" loading={busy} onClick={() => void act(po, "approve")}>{t("com.approve")}</Button> : null}
              {po.status === "approved" && perms.create ? <Button size="sm" variant="ghost" loading={busy} onClick={() => void act(po, "ordered")}>{t("com.markOrdered")}</Button> : null}
              {(po.status === "ordered" || po.status === "partially_received") && perms.receive ? (
                <Button size="sm" variant="ghost" onClick={() => { setReceiving({ ...po, opId: newOperationId() }); setGot(Object.fromEntries(po.lines.map((l) => [l.productId, String(Math.max(0, l.qtyOrderedMilli - l.qtyReceivedMilli) / 1000)]))); }}>
                  {t("com.receive")}
                </Button>
              ) : null}
              {["draft", "submitted", "approved", "ordered"].includes(po.status) && perms.create ? <Button size="sm" variant="text" loading={busy} onClick={() => void act(po, "cancel", { reason: "cancelled from the app" })}>{t("common.cancel")}</Button> : null}
            </div>
          </div>
        ))}
      </section>

      {perms.create ? (
        draft ? (
          <section className="card pad stack-sm" aria-labelledby="po-new">
            <h2 id="po-new" className="t1" style={{ margin: 0 }}>{t("com.newPurchaseOrder")}</h2>
            <ChipGroup label={t("com.supplier")} value={draft.supplierId} onChange={(v) => setDraft({ ...draft, supplierId: v })} options={suppliers.map((s) => ({ value: s.id, label: s.name }))} />
            <SearchField label={t("com.searchProduct")} placeholder={t("com.searchProduct")} value={q} onChange={(e) => setQ(e.target.value)} />
            {q.trim().length >= 2 ? (
              <div className="list">
                {found.map((p) => (
                  <button key={p.id} type="button" className="row" onClick={() => { if (!draft.lines.some((l) => l.productId === p.id)) setDraft({ ...draft, lines: [...draft.lines, { productId: p.id, name: p.name, unit: p.unit, qty: "1", cost: p.costMinor ? String(p.costMinor / 100) : "" }] }); setQ(""); setFound([]); }}>
                    {p.name}
                  </button>
                ))}
              </div>
            ) : null}
            {draft.lines.map((l, i) => (
              <div key={l.productId} className="between" style={{ gap: 8 }}>
                <span className="grow">{l.name}</span>
                <TextField label={t(`com.unit_${l.unit}` as TKey)} inputMode="decimal" value={l.qty} onChange={(e) => setDraft({ ...draft, lines: draft.lines.map((x, j) => (j === i ? { ...x, qty: e.target.value } : x)) })} />
                <TextField label={t("com.unitCost")} inputMode="decimal" value={l.cost} onChange={(e) => setDraft({ ...draft, lines: draft.lines.map((x, j) => (j === i ? { ...x, cost: e.target.value } : x)) })} />
              </div>
            ))}
            <Button
              loading={busy}
              disabled={!draft.supplierId || !draft.lines.length || draft.lines.some((l) => !parseQty(l.qty) || parseAmountToMinor(l.cost) === null)}
              onClick={async () => {
                if (await run("/api/m/commerce/purchase-orders", { body: { supplierId: draft.supplierId, lines: draft.lines.map((l) => ({ productId: l.productId, qtyMilli: parseQty(l.qty), unitCostMinor: parseAmountToMinor(l.cost) })) } }, "com.poCreated")) setDraft(null);
              }}
            >
              {t("com.createPurchaseOrder")}
            </Button>
            <Button variant="ghost" onClick={() => setDraft(null)}>{t("common.cancel")}</Button>
          </section>
        ) : suppliers.length ? (
          <Button variant="ghost" onClick={() => setDraft({ supplierId: suppliers[0]!.id, lines: [] })}>{t("com.newPurchaseOrder")}</Button>
        ) : null
      ) : null}

      <section className="card pad stack-sm" aria-labelledby="sup-list">
        <h2 id="sup-list" className="t1" style={{ margin: 0 }}>{t("com.suppliers")}</h2>
        {suppliers.map((s) => (
          <div key={s.id} className="between">
            <span>{s.name}</span>
            <span className="cap">
              {s.phone ? <bdi dir="ltr">{s.phone}</bdi> : null}
              {s.leadTimeDays !== null ? <> · {t("com.leadTime")} {s.leadTimeDays}</> : null}
            </span>
          </div>
        ))}
        {perms.create ? (
          <>
            <TextField label={t("com.supplierName")} value={sup.name} onChange={(e) => setSup({ ...sup, name: e.target.value })} maxLength={120} />
            <TextField label={t("com.phone")} inputMode="tel" value={sup.phone} onChange={(e) => setSup({ ...sup, phone: e.target.value })} maxLength={30} />
            <TextField label={t("com.leadTimeDays")} inputMode="numeric" value={sup.lead} onChange={(e) => setSup({ ...sup, lead: e.target.value })} />
            <Button variant="ghost" loading={busy} disabled={!sup.name.trim()} onClick={async () => { if (await run("/api/m/commerce/suppliers", { body: { name: sup.name, phone: sup.phone || null, leadTimeDays: sup.lead ? Number(sup.lead) : null } }, "com.supplierCreated")) setSup({ name: "", phone: "", lead: "" }); }}>
              {t("com.addSupplier")}
            </Button>
          </>
        ) : null}
      </section>

      <Sheet open={Boolean(receiving)} onClose={() => setReceiving(null)} labelledBy="po-recv" busy={busy}>
        {receiving ? (
          <div className="stack-sm">
            <h2 id="po-recv" className="t1">{t("com.receiveDelivery")}</h2>
            <p className="cap" style={{ margin: 0 }}>{t("com.receiveHelp")}</p>
            {receiving.lines.map((l) => (
              <TextField key={l.productId} label={`${l.name} (${t("com.ordered")} ${formatQty(l.qtyOrderedMilli, l.unit, locale, t)}, ${t("com.received")} ${formatQty(l.qtyReceivedMilli, l.unit, locale, t)})`} inputMode="decimal" value={got[l.productId] ?? ""} onChange={(e) => setGot({ ...got, [l.productId]: e.target.value })} />
            ))}
            <Button
              loading={busy}
              onClick={async () => {
                const lines = receiving.lines.map((l) => ({ productId: l.productId, qtyMilli: parseQty(got[l.productId] ?? "0") ?? 0 })).filter((l) => l.qtyMilli > 0);
                if (await act(receiving, "receive", { operationId: receiving.opId, lines })) setReceiving(null);
              }}
            >
              {t("com.confirmReceipt")}
            </Button>
          </div>
        ) : null}
      </Sheet>
    </div>
  );
}
