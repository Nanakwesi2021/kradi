"use client";

import { useState } from "react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { ChipGroup, TextField } from "@/components/ui/Fields";
import { useI18n } from "@/i18n/client";
import type { TKey } from "@/i18n/translate";
import { useAction } from "./shared";
import { formatDay } from "@/lib/dates";

export interface CrmView {
  accountId: string;
  tags: string[];
  segments: string[];
  notes: { id: string; category: string; body: string; visibility: string; createdAt: string }[];
  purchases: number;
}

const CATS = ["preference", "delivery", "service", "general"] as const;

/**
 * CRM on the customer page (§26–§30): tags, notes and segments for serving
 * this customer in this shop. Not a credit file: blacklist wording is refused
 * by the server, and credit decisions use the limit and the ledger only.
 */
export function CustomerCrm({ data, canManagers }: { data: CrmView; canManagers: boolean }) {
  const { t, locale } = useI18n();
  const { run, busy } = useAction();
  const [tag, setTag] = useState("");
  const [note, setNote] = useState({ category: "preference" as (typeof CATS)[number], body: "", visibility: "staff" as "staff" | "managers" });
  const base = `/api/m/commerce/customers/${data.accountId}`;
  return (
    <section className="card pad stack-sm" aria-labelledby="crm">
      <h2 id="crm" className="t1" style={{ margin: 0 }}>{t("com.crm")}</h2>
      {data.segments.length ? (
        <div className="chips">
          {data.segments.map((s) => (
            <Badge key={s} tone="neutral">{t(`com.seg_${s}` as TKey)}</Badge>
          ))}
        </div>
      ) : null}
      <div className="chips">
        {data.tags.map((x) => (
          <button key={x} type="button" className="chip" aria-label={`${t("com.removeTag")} ${x}`} onClick={() => void run(`${base}/tags?tag=${encodeURIComponent(x)}`, { method: "DELETE" })}>
            {x} ×
          </button>
        ))}
      </div>
      <form className="between" style={{ gap: 8 }} onSubmit={async (e) => { e.preventDefault(); if (tag.trim() && (await run(`${base}/tags`, { body: { tag } }))) setTag(""); }}>
        <div className="grow">
          <TextField label={t("com.addTag")} value={tag} onChange={(e) => setTag(e.target.value)} maxLength={24} />
        </div>
        <Button type="submit" size="sm" variant="ghost" loading={busy}>{t("com.add")}</Button>
      </form>
      <p className="cap" style={{ margin: 0 }}>{t("com.notesRule")}</p>
      {data.notes.map((n) => (
        <div key={n.id} className="stack-sm">
          <div className="between cap">
            <span>
              {t(`com.nc_${n.category}` as TKey)} · {formatDay(n.createdAt, locale)}
              {n.visibility === "managers" ? <> · {t("com.managersOnly")}</> : null}
            </span>
            <Button size="sm" variant="text" loading={busy} onClick={() => void run(`${base}/notes/${n.id}`, { method: "DELETE" })}>{t("com.remove")}</Button>
          </div>
          <p className="t2" style={{ margin: 0, whiteSpace: "pre-wrap" }}>{n.body}</p>
        </div>
      ))}
      <ChipGroup label={t("com.noteType")} value={note.category} onChange={(v) => setNote({ ...note, category: v })} options={CATS.map((c) => ({ value: c, label: t(`com.nc_${c}` as TKey) }))} />
      <TextField label={t("com.note")} multiline value={note.body} onChange={(e) => setNote({ ...note, body: e.target.value })} maxLength={500} />
      {canManagers ? (
        <ChipGroup label={t("com.visibleTo")} value={note.visibility} onChange={(v) => setNote({ ...note, visibility: v })} options={[{ value: "staff" as const, label: t("com.allStaff") }, { value: "managers" as const, label: t("com.managersOnly") }]} />
      ) : null}
      <Button variant="ghost" loading={busy} disabled={!note.body.trim()} onClick={async () => { if (await run(`${base}/notes`, { body: { category: note.category, body: note.body, visibility: note.visibility } }, "com.noteSaved")) setNote({ ...note, body: "" }); }}>
        {t("com.addNote")}
      </Button>
    </section>
  );
}
