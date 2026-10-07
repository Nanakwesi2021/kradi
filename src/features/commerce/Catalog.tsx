"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { ChipGroup, SearchField, TextField } from "@/components/ui/Fields";
import { Money } from "@/components/ui/Money";
import { Sheet } from "@/components/ui/Sheet";
import { useI18n } from "@/i18n/client";
import type { TKey } from "@/i18n/translate";
import { newOperationId } from "@/client/api";
import { parseAmountToMinor } from "@/lib/money";
import { formatQty, parseQty, useAction } from "./shared";

export interface CatalogItem {
  id: string;
  sku: string;
  barcode: string | null;
  name: string;
  unit: string;
  costMinor: number | null;
  lowStockMilli: number | null;
  status: string;
  price: { priceMinor: number; scope: string; kind: string } | null;
}

const UNITS = ["piece", "pack", "box", "kg", "g", "l", "ml", "m"] as const;

/**
 * Catalog (§6–§9). Prices are versions: changing one adds a new version from
 * now on; past sales keep theirs. An organization price needs the owner; a
 * shop price, a manager.
 */
export function Catalog({ items, q, canManage, canOrgPrice, inventory }: { items: CatalogItem[]; q: string; canManage: boolean; canOrgPrice: boolean; inventory: boolean }) {
  const { t, locale } = useI18n();
  const { run, busy } = useAction();
  const [creating, setCreating] = useState(false);
  const [f, setF] = useState({ name: "", sku: "", barcode: "", unit: "piece" as (typeof UNITS)[number], price: "", cost: "", low: "", opening: "" });
  const [edit, setEdit] = useState<CatalogItem | null>(null);
  const [price, setPrice] = useState({ value: "", scope: "shop" as "shop" | "organization", reason: "" });

  const create = async () => {
    const priceMinor = parseAmountToMinor(f.price);
    const p = await run<{ id: string }>(
      "/api/m/commerce/products",
      { body: { name: f.name, sku: f.sku || undefined, barcode: f.barcode || null, unit: f.unit, priceMinor: priceMinor ?? undefined, costMinor: f.cost ? parseAmountToMinor(f.cost) : null, lowStockMilli: f.low ? parseQty(f.low) : null } },
      "com.productCreated",
    );
    const opening = parseQty(f.opening);
    if (p && inventory && opening) await run("/api/m/commerce/stock", { body: { productId: p.id, type: "OPENING_BALANCE", qtyMilli: opening, reason: "opening stock", operationId: newOperationId() } });
    if (p) {
      setCreating(false);
      setF({ name: "", sku: "", barcode: "", unit: "piece", price: "", cost: "", low: "", opening: "" });
    }
  };

  return (
    <div className="stack-sm" style={{ gap: 14 }}>
      <form method="get" role="search">
        <SearchField label={t("com.searchProduct")} name="q" defaultValue={q} placeholder={t("com.searchProduct")} />
      </form>
      {canManage ? (
        creating ? (
          <section className="card pad stack-sm" aria-labelledby="new-prod">
            <h2 id="new-prod" className="t1" style={{ margin: 0 }}>{t("com.newProduct")}</h2>
            <TextField label={t("com.productName")} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} maxLength={120} required />
            <TextField label={t("com.sku")} help={t("com.skuHelp")} value={f.sku} onChange={(e) => setF({ ...f, sku: e.target.value })} maxLength={40} />
            <TextField label={t("com.barcode")} value={f.barcode} onChange={(e) => setF({ ...f, barcode: e.target.value })} inputMode="numeric" maxLength={32} />
            <ChipGroup label={t("com.unit")} value={f.unit} onChange={(u) => setF({ ...f, unit: u })} options={UNITS.map((u) => ({ value: u, label: t(`com.unit_${u}` as TKey) }))} />
            <TextField label={t("com.price")} help={t("com.priceHelp")} inputMode="decimal" value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} />
            <TextField label={t("com.cost")} inputMode="decimal" value={f.cost} onChange={(e) => setF({ ...f, cost: e.target.value })} />
            {inventory ? (
              <>
                <TextField label={t("com.lowStock")} help={t("com.lowStockHelp")} inputMode="decimal" value={f.low} onChange={(e) => setF({ ...f, low: e.target.value })} />
                <TextField label={t("com.openingStock")} help={t("com.openingStockHelp")} inputMode="decimal" value={f.opening} onChange={(e) => setF({ ...f, opening: e.target.value })} />
              </>
            ) : null}
            <Button loading={busy} disabled={!f.name.trim()} onClick={() => void create()}>{t("common.save")}</Button>
            <Button variant="ghost" onClick={() => setCreating(false)}>{t("common.cancel")}</Button>
          </section>
        ) : (
          <Button variant="ghost" onClick={() => setCreating(true)}>{t("com.newProduct")}</Button>
        )
      ) : null}
      <div className="list">
        {items.length ? (
          items.map((p) => (
            <button key={p.id} type="button" className="row" onClick={() => canManage && setEdit(p)} disabled={!canManage}>
              <div className="grow">
                <div className="t1">{p.name}</div>
                <div className="cap">
                  <bdi dir="ltr">{p.sku}</bdi>
                  {p.barcode ? <> · <bdi dir="ltr">{p.barcode}</bdi></> : null} · {t(`com.unit_${p.unit}` as TKey)}
                  {p.lowStockMilli !== null ? <> · {t("com.lowAt")} {formatQty(p.lowStockMilli, p.unit, locale, t)}</> : null}
                </div>
              </div>
              {p.price ? <Money minor={p.price.priceMinor} locale={locale} /> : <span className="cap">{t("com.noPrice")}</span>}
            </button>
          ))
        ) : (
          <div className="row cap">{t("com.noProducts")}</div>
        )}
      </div>
      <Sheet open={Boolean(edit)} onClose={() => setEdit(null)} labelledBy="edit-prod" busy={busy}>
        {edit ? (
          <div className="stack-sm">
            <h2 id="edit-prod" className="t1">{edit.name}</h2>
            <p className="cap" style={{ margin: 0 }}>{t("com.priceVersionHelp")}</p>
            <TextField label={t("com.newPrice")} inputMode="decimal" value={price.value} onChange={(e) => setPrice({ ...price, value: e.target.value })} />
            {canOrgPrice ? <ChipGroup label={t("com.priceScope")} value={price.scope} onChange={(s) => setPrice({ ...price, scope: s })} options={[{ value: "shop" as const, label: t("com.thisShop") }, { value: "organization" as const, label: t("com.allShops") }]} /> : null}
            <TextField label={t("com.reason")} value={price.reason} onChange={(e) => setPrice({ ...price, reason: e.target.value })} maxLength={200} />
            <Button
              loading={busy}
              disabled={!parseAmountToMinor(price.value)}
              onClick={async () => {
                const ok = await run(`/api/m/commerce/products/${edit.id}/prices`, { body: { priceMinor: parseAmountToMinor(price.value), scope: price.scope, reason: price.reason || undefined } }, "com.priceSaved");
                if (ok) {
                  setEdit(null);
                  setPrice({ value: "", scope: "shop", reason: "" });
                }
              }}
            >
              {t("com.savePrice")}
            </Button>
            <Button variant="ghost" loading={busy} onClick={async () => { if (await run(`/api/m/commerce/products/${edit.id}`, { method: "PATCH", body: { status: edit.status === "active" ? "archived" : "active" } }, "com.productUpdated")) setEdit(null); }}>
              {t(edit.status === "active" ? "com.archive" : "com.unarchive")}
            </Button>
          </div>
        ) : null}
      </Sheet>
    </div>
  );
}
