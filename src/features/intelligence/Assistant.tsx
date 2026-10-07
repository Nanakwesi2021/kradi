"use client";

import Link from "next/link";
import { useId, useRef, useState } from "react";
import { api } from "@/client/api";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { Money } from "@/components/ui/Money";
import { useToast } from "@/components/ui/Toast";
import { useI18n } from "@/i18n/client";
import type { TKey } from "@/i18n/translate";
import { formatMoney } from "@/lib/money";
import { useSync } from "@/client/offline/SyncProvider";
import { displayVars } from "./vars";

interface Proposal {
  kind: "record_payment";
  accountId: string;
  accountName: string;
  amountMinor: number;
  balanceMinor: number;
  operationId: string;
}
interface Reply {
  status: "answered" | "needs_confirmation" | "clarify" | "not_understood" | "denied" | "quota_exceeded";
  answer?: { key: string; vars: Record<string, string | number> };
  items?: { id: string; label: string; minor: number; at?: string; reference?: string }[];
  sources?: { type: string; id: string; reference?: string }[];
  candidates?: { id: string; name: string; balanceMinor: number }[];
  /** Clarification: each option is a follow-up question, asked in the merchant's language. */
  options?: { key: string }[];
  proposal?: Proposal;
  href?: string;
}
type Turn = { id: number; q: string; reply?: Reply; error?: string; outcome?: "recorded" | "cancelled"; txId?: string };

/**
 * Merchant assistant screen (Phase 12 §30–§32, §49–§50, §62). The answer
 * sentence is a translation with exact values from the server; amounts are
 * formatted by the app's money formatter. A payment proposal is only a
 * question: on "Confirm" the normal payment endpoint runs with the
 * proposal's idempotency key; on "Cancel" nothing happens.
 */
export function Assistant() {
  const { t, locale } = useI18n();
  const toast = useToast();
  const { indicator } = useSync();
  const inputId = useId();
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [turns, setTurns] = useState<Turn[]>([]);
  const seq = useRef(0);
  const offline = indicator === "offline";

  const ask = async (question: string) => {
    const text = question.trim();
    if (!text || busy) return;
    const id = ++seq.current;
    setTurns((ts) => [...ts, { id, q: text }]);
    setQ("");
    setBusy(true);
    const r = await api<Reply>("/api/m/assistant", { body: { question: text } });
    setBusy(false);
    setTurns((ts) => ts.map((x) => (x.id === id ? (r.ok ? { ...x, reply: r.data } : { ...x, error: r.message ?? t(`errors.${r.code}`) }) : x)));
  };

  const confirm = async (turn: Turn, p: Proposal) => {
    setBusy(true);
    const r = await api<{ transaction: { id: string } }>(`/api/accounts/${p.accountId}/payment`, { body: { amountMinor: p.amountMinor, method: "cash", operationId: p.operationId, notify: true } });
    setBusy(false);
    if (!r.ok) {
      toast(r.message ?? t(`errors.${r.code}`), "error");
      return;
    }
    setTurns((ts) => ts.map((x) => (x.id === turn.id ? { ...x, outcome: "recorded", txId: r.data.transaction.id } : x)));
    toast(t("assistant.recorded", { amount: formatMoney(p.amountMinor, locale), name: p.accountName }));
  };

  const sentence = (r: Reply) => (r.status === "quota_exceeded" ? t("assistant.quota") : r.answer ? t(r.answer.key as TKey, displayVars(r.answer.vars, locale)) : t("assistant.a.not_understood"));

  return (
    <div className="scroll" style={{ gap: 14 }}>
      <p className="t2" style={{ margin: 0 }}>
        {t("assistant.intro")}
      </p>
      {offline ? (
        <p className="banner bg-neutral rounded" role="status" style={{ margin: 0 }}>
          <Icon name="wifioff" size={20} />
          {t("assistant.offline")}
        </p>
      ) : null}

      <div className="stack-sm" aria-live="polite" style={{ gap: 12 }}>
        {turns.map((turn) => (
          <div key={turn.id} className="stack-sm" style={{ gap: 6 }}>
            <p className="card pad t2" style={{ margin: 0, alignSelf: "flex-end", maxWidth: "85%", background: "var(--surface-2, var(--card))" }}>
              <span className="sr-only">{t("assistant.you")}: </span>
              {turn.q}
            </p>
            {turn.error ? (
              <p className="banner bg-err rounded" role="alert" style={{ margin: 0 }}>
                {turn.error}
              </p>
            ) : turn.reply ? (
              <div className="card pad stack-sm" style={{ gap: 8 }}>
                <span className="sr-only">{t("assistant.kredi")}: </span>
                <p style={{ margin: 0, fontSize: 16, fontWeight: 500, lineHeight: 1.45 }}>{sentence(turn.reply)}</p>
                {turn.reply.items?.length ? (
                  <ul className="list" style={{ listStyle: "none", padding: 0, margin: 0 }}>
                    {turn.reply.items.map((i) => (
                      <li key={i.id}>
                        <Link className="row" href={i.reference ? `/m/tx/${i.id}` : `/m/customers/${i.id}`}>
                          <span className="grow t2" style={{ color: "var(--ink)" }}>
                            {i.label}
                            {i.reference ? (
                              <bdi dir="ltr" className="cap num" style={{ display: "block" }}>
                                {i.reference}
                              </bdi>
                            ) : null}
                          </span>
                          <Money minor={i.minor} locale={locale} className="t1" />
                        </Link>
                      </li>
                    ))}
                  </ul>
                ) : null}
                {turn.reply.options?.length ? (
                  <div role="group" aria-label={t("assistant.clarifyTitle")} className="row2" style={{ flexWrap: "wrap" }}>
                    {turn.reply.options.map((o) => (
                      <Button key={o.key} variant="ghost" onClick={() => void ask(t(o.key as TKey))} disabled={busy}>
                        {t(o.key as TKey)}
                      </Button>
                    ))}
                  </div>
                ) : null}
                {turn.reply.candidates?.length ? (
                  <ul className="list" style={{ listStyle: "none", padding: 0, margin: 0 }}>
                    {turn.reply.candidates.map((c) => (
                      <li key={c.id}>
                        <Link className="row" href={`/m/customers/${c.id}/pay`}>
                          <span className="grow t2" style={{ color: "var(--ink)" }}>
                            {c.name}
                          </span>
                          <Money minor={c.balanceMinor} locale={locale} className="t1" />
                        </Link>
                      </li>
                    ))}
                  </ul>
                ) : null}
                {turn.reply.proposal && turn.reply.proposal.amountMinor <= turn.reply.proposal.balanceMinor ? (
                  turn.outcome === "recorded" ? (
                    <Link className="btn b-ghost" href={`/m/tx/${turn.txId}`}>
                      <Icon name="receipt" />
                      {t("assistant.openReceipt")}
                    </Link>
                  ) : turn.outcome === "cancelled" ? (
                    <p className="cap" style={{ margin: 0 }}>
                      {t("assistant.cancelled")}
                    </p>
                  ) : (
                    <div role="group" aria-label={t("assistant.confirmTitle")} className="row2">
                      <Button variant="pay" onClick={() => void confirm(turn, turn.reply!.proposal!)} loading={busy} disabled={offline}>
                        <Icon name="check" />
                        {t("assistant.confirm")}
                      </Button>
                      <Button variant="ghost" onClick={() => setTurns((ts) => ts.map((x) => (x.id === turn.id ? { ...x, outcome: "cancelled" } : x)))} disabled={busy}>
                        {t("common.cancel")}
                      </Button>
                    </div>
                  )
                ) : null}
                {turn.reply.href && (turn.reply.sources?.length || turn.reply.status === "answered") ? (
                  <Link className="cap" href={turn.reply.href} style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>
                    {turn.reply.sources?.length ? `${t("assistant.basedOn", { n: turn.reply.sources.length })} · ` : ""}
                    {t("assistant.seeRecords")}
                    <Icon name="chev" size={16} />
                  </Link>
                ) : null}
              </div>
            ) : (
              <p className="cap" style={{ margin: 0 }}>
                …
              </p>
            )}
          </div>
        ))}
      </div>

      {turns.length === 0 ? (
        <div className="chips">
          {(["s1", "s2", "s3", "s4", "s5"] as const).map((k) => (
            <button key={k} type="button" className="chip" onClick={() => void ask(t(`assistant.${k}`))} disabled={offline || busy}>
              {t(`assistant.${k}`)}
            </button>
          ))}
        </div>
      ) : null}

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void ask(q);
        }}
        className="stack-sm"
        style={{ gap: 8 }}
      >
        <label htmlFor={inputId} className="lbl">
          {t("assistant.label")}
        </label>
        <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) auto", gap: 8 }}>
          <div className="field">
            <input id={inputId} value={q} maxLength={300} onChange={(e) => setQ(e.target.value)} placeholder={t("assistant.placeholder")} disabled={offline} autoComplete="off" />
          </div>
          <Button type="submit" loading={busy} disabled={offline || !q.trim()} className="ask-btn">
            <Icon name="send" />
            {t("assistant.send")}
          </Button>
        </div>
      </form>
      <p className="cap" style={{ margin: 0 }}>
        {t("assistant.disclaimer")}
      </p>
    </div>
  );
}
