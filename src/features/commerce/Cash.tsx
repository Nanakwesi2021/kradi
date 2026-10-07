"use client";

import { useState } from "react";
import { newOperationId } from "@/client/api";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { ChipGroup, TextField } from "@/components/ui/Fields";
import { Money } from "@/components/ui/Money";
import { useI18n } from "@/i18n/client";
import { parseAmountToMinor } from "@/lib/money";
import { useAction } from "./shared";
import { formatDay } from "@/lib/dates";

export interface RegisterView {
  id: string;
  name: string;
  open: { id: string; openedAt: string; totals: { openingFloatMinor: number; salesMinor: number; refundsMinor: number; addedMinor: number; removedMinor: number; expectedMinor: number } } | null;
}
export interface ClosedSession {
  id: string;
  register: string;
  closedAt: string;
  expectedMinor: number;
  countedMinor: number;
  varianceMinor: number;
  reviewStatus: string;
}

/**
 * Cash drawer (§37–§39). Expected cash is computed from recorded movements;
 * the cashier counts, the difference is kept as is. Large differences wait
 * for a manager's review (never the person who closed).
 */
export function Cash({ registers, closed, canReview, canCreate }: { registers: RegisterView[]; closed: ClosedSession[]; canReview: boolean; canCreate: boolean }) {
  const { t, locale } = useI18n();
  const { run, busy } = useAction();
  const [name, setName] = useState("");
  const [float, setFloat] = useState<Record<string, string>>({});
  const [move, setMove] = useState<Record<string, { type: "add" | "remove"; amount: string; reason: string }>>({});
  // One operation id per drawer entry until it is recorded (a retry is applied once).
  const [moveOp, setMoveOp] = useState<Record<string, string>>({});
  const [counted, setCounted] = useState<Record<string, string>>({});
  const [note, setNote] = useState<Record<string, string>>({});

  return (
    <div className="stack-sm" style={{ gap: 14 }}>
      {registers.map((r) => (
        <section key={r.id} className="card pad stack-sm" aria-labelledby={`reg-${r.id}`}>
          <div className="between">
            <h2 id={`reg-${r.id}`} className="t1" style={{ margin: 0 }}>{r.name}</h2>
            <Badge tone={r.open ? "pay" : "neutral"}>{t(r.open ? "com.drawerOpen" : "com.drawerClosed")}</Badge>
          </div>
          {r.open ? (
            <>
              {(
                [
                  ["com.openingFloat", r.open.totals.openingFloatMinor],
                  ["com.cashSales", r.open.totals.salesMinor],
                  ["com.cashAdded", r.open.totals.addedMinor],
                  ["com.cashRemoved", -r.open.totals.removedMinor],
                  ["com.cashRefunds", -r.open.totals.refundsMinor],
                ] as const
              ).map(([k, v]) => (
                <div key={k} className="between cap">
                  <span>{t(k)}</span>
                  <Money minor={v} locale={locale} signed={k !== "com.openingFloat"} />
                </div>
              ))}
              <div className="between t1">
                <span>{t("com.expectedCash")}</span>
                <Money minor={r.open.totals.expectedMinor} locale={locale} />
              </div>
              <details>
                <summary className="cap">{t("com.addRemoveCash")}</summary>
                <div className="stack-sm" style={{ marginTop: 8 }}>
                  <ChipGroup label={t("com.direction")} value={move[r.id]?.type ?? "remove"} onChange={(v) => setMove({ ...move, [r.id]: { ...(move[r.id] ?? { amount: "", reason: "" }), type: v } })} options={[{ value: "add" as const, label: t("com.add") }, { value: "remove" as const, label: t("com.removeQty") }]} />
                  <TextField label={t("com.amount")} inputMode="decimal" value={move[r.id]?.amount ?? ""} onChange={(e) => setMove({ ...move, [r.id]: { ...(move[r.id] ?? { type: "remove", reason: "" }), amount: e.target.value } })} />
                  <TextField label={t("com.reason")} value={move[r.id]?.reason ?? ""} onChange={(e) => setMove({ ...move, [r.id]: { ...(move[r.id] ?? { type: "remove", amount: "" }), reason: e.target.value } })} maxLength={200} />
                  <Button
                    variant="ghost"
                    loading={busy}
                    disabled={!parseAmountToMinor(move[r.id]?.amount ?? "") || (move[r.id]?.reason ?? "").trim().length < 3}
                    onClick={async () => {
                      const m = move[r.id]!;
                      const opId = moveOp[r.id] ?? newOperationId();
                      setMoveOp({ ...moveOp, [r.id]: opId });
                      if (await run(`/api/m/commerce/cash/sessions/${r.open!.id}/movement`, { body: { type: m.type ?? "remove", amountMinor: parseAmountToMinor(m.amount), reason: m.reason, operationId: opId } }, "com.cashRecorded")) {
                        setMove({ ...move, [r.id]: { type: "remove", amount: "", reason: "" } });
                        setMoveOp({ ...moveOp, [r.id]: newOperationId() });
                      }
                    }}
                  >
                    {t("common.save")}
                  </Button>
                </div>
              </details>
              <TextField label={t("com.countedCash")} help={t("com.countedCashHelp")} inputMode="decimal" value={counted[r.id] ?? ""} onChange={(e) => setCounted({ ...counted, [r.id]: e.target.value })} />
              <Button loading={busy} disabled={parseAmountToMinor(counted[r.id] ?? "") === null} onClick={() => void run(`/api/m/commerce/cash/sessions/${r.open!.id}/close`, { body: { countedMinor: parseAmountToMinor(counted[r.id] ?? "") } }, "com.drawerClosedDone")}>
                {t("com.closeDrawer")}
              </Button>
            </>
          ) : (
            <>
              <TextField label={t("com.openingFloat")} inputMode="decimal" value={float[r.id] ?? ""} onChange={(e) => setFloat({ ...float, [r.id]: e.target.value })} />
              <Button loading={busy} disabled={parseAmountToMinor(float[r.id] ?? "") === null} onClick={() => void run("/api/m/commerce/cash/sessions", { body: { registerId: r.id, openingFloatMinor: parseAmountToMinor(float[r.id] ?? "") } }, "com.drawerOpened")}>
                {t("com.openDrawer")}
              </Button>
            </>
          )}
        </section>
      ))}
      {canCreate ? (
        <section className="card pad stack-sm">
          <TextField label={t("com.newRegister")} value={name} onChange={(e) => setName(e.target.value)} maxLength={40} />
          <Button variant="ghost" loading={busy} disabled={!name.trim()} onClick={async () => { if (await run("/api/m/commerce/cash", { body: { name } }, "com.registerCreated")) setName(""); }}>
            {t("com.addRegister")}
          </Button>
        </section>
      ) : null}
      {closed.length ? (
        <section className="card pad stack-sm" aria-labelledby="closed">
          <h2 id="closed" className="t1" style={{ margin: 0 }}>{t("com.recentClosings")}</h2>
          {closed.map((s) => (
            <div key={s.id} className="stack-sm">
              <div className="between">
                <span>
                  {s.register} · {formatDay(s.closedAt, locale)}
                </span>
                <span>
                  {t("com.variance")} <Money minor={s.varianceMinor} locale={locale} signed />
                </span>
              </div>
              {s.reviewStatus === "required" ? (
                canReview ? (
                  <div className="stack-sm">
                    <TextField label={t("com.reviewNote")} value={note[s.id] ?? ""} onChange={(e) => setNote({ ...note, [s.id]: e.target.value })} maxLength={300} />
                    <Button size="sm" variant="ghost" loading={busy} disabled={(note[s.id] ?? "").trim().length < 3} onClick={() => void run(`/api/m/commerce/cash/sessions/${s.id}/review`, { body: { note: note[s.id] } }, "com.reviewed")}>
                      {t("com.markReviewed")}
                    </Button>
                  </div>
                ) : (
                  <Badge tone="warn">{t("com.reviewRequired")}</Badge>
                )
              ) : null}
            </div>
          ))}
        </section>
      ) : null}
    </div>
  );
}
