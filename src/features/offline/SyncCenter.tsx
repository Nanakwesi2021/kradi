"use client";

import Link from "next/link";
import { useState } from "react";
import { api } from "@/client/api";
import { useSync } from "@/client/offline/SyncProvider";
import { displayStatus, type DisplayStatus, type SyncOp } from "@/client/offline/model";
import { Badge, type BadgeTone } from "@/components/ui/Badge";
import { Button, LinkButton } from "@/components/ui/Button";
import { ChipGroup, TextField } from "@/components/ui/Fields";
import { Icon, type IconName } from "@/components/ui/Icon";
import { Money } from "@/components/ui/Money";
import { Sheet } from "@/components/ui/Sheet";
import { useToast } from "@/components/ui/Toast";
import { useI18n } from "@/i18n/client";
import type { TKey } from "@/i18n/translate";
import { formatWhen } from "@/lib/dates";
import { conflictMessage } from "./conflicts";

const STATUS: Record<DisplayStatus, { tone: BadgeTone; icon: IconName; key: TKey }> = {
  local_only: { tone: "sync", icon: "clock", key: "offline.statusLocalOnly" },
  pending_sync: { tone: "sync", icon: "refresh", key: "offline.statusPendingSync" },
  posted: { tone: "pay", icon: "check", key: "offline.statusPosted" },
  failed: { tone: "warn", icon: "alert", key: "offline.statusFailedFinal" },
  conflict: { tone: "err", icon: "alert", key: "offline.statusConflict" },
  cancelled: { tone: "neutral", icon: "x", key: "offline.statusCancelled" },
};

/**
 * M25 Sync center (Phase 6 §26). Waiting operations go by themselves. What
 * needs the merchant is explained in one sentence with the actions that make
 * sense for that refusal: view the existing customer, use it, create anyway,
 * send again, post with an owner override, or remove from this phone (it was
 * never posted). Nothing here changes a balance by itself.
 */
export function SyncCenter({ canOverride }: { canOverride: boolean }) {
  const { t, locale } = useI18n();
  const toast = useToast();
  const s = useSync();
  const [overriding, setOverriding] = useState<SyncOp | null>(null);
  const [reasonChoice, setReasonChoice] = useState<"trusted" | "exceptional" | "other" | null>(null);
  const [reasonText, setReasonText] = useState("");
  const [busy, setBusy] = useState(false);

  const name = (o: SyncOp) => (o.kind === "createCustomer" ? String(o.body.name ?? "") : (o.display.customerName ?? t("activity.cashSales")));
  const amount = (o: SyncOp) => (typeof o.body.amountMinor === "number" ? o.body.amountMinor : null);

  const row = (o: SyncOp) => {
    const st = STATUS[displayStatus(o)];
    const sign = o.kind === "payment" ? "-" : "+";
    const icon: IconName = o.kind === "createCustomer" ? "user" : o.kind === "payment" ? "down" : o.kind === "credit" ? "up" : o.kind === "reversal" ? "undo" : "cash";
    const tone = o.kind === "payment" ? "pay" : o.kind === "credit" ? "credit" : "neutral";
    const a = amount(o);
    return (
      <div key={o.operationId} className="row static" style={{ alignItems: "flex-start" }}>
        <span className={`ic-c bg-${tone}`}>
          <Icon name={icon} size={20} />
        </span>
        <div className="grow">
          <div className="t1">{name(o)}</div>
          <div className="cap">
            {o.kind === "createCustomer" ? t("offline.kindCustomer") : o.kind === "reversal" ? t("offline.kindReversal") : null}
            {o.kind === "createCustomer" || o.kind === "reversal" ? " · " : null}
            {formatWhen((o.body.clientRecordedAt as string | undefined) ?? o.createdAt, locale)}
          </div>
          <div className="chips" style={{ marginTop: 4, gap: 4 }}>
            <Badge tone={st.tone} icon={st.icon}>
              {t(st.key)}
            </Badge>
            {o.result?.reference ? <span className="mono">{o.result.reference}</span> : <span className="cap mono">{o.displayId}</span>}
          </div>
        </div>
        {a !== null ? (
          <Money minor={a} locale={locale} sign={o.kind === "cashSale" ? undefined : sign} className={`t1 ${o.kind === "payment" ? "c-pay" : o.kind === "credit" ? "c-credit" : ""}`} />
        ) : null}
      </div>
    );
  };

  const overrideReason =
    reasonChoice === "trusted" ? t("confirm.reasonTrusted") : reasonChoice === "exceptional" ? t("confirm.reasonExceptional") : reasonText.trim().length >= 3 ? reasonText.trim() : null;

  const override = async () => {
    const o = overriding;
    if (!o?.accountId || !overrideReason) return;
    setBusy(true);
    // Same operation id: if the queued copy was applied meanwhile, this returns it instead of posting again.
    const r = await api<{ transaction: { id: string; reference: string; balanceAfterMinor: number } }>(`/api/accounts/${o.accountId}/credit`, {
      body: { ...o.body, overrideLimit: true, overrideReason },
    });
    setBusy(false);
    if (!r.ok) {
      toast(r.message ?? t(`errors.${r.code}`), "error");
      return;
    }
    await s.markSynced(o.operationId, { accountId: o.accountId, transactionId: r.data.transaction.id, reference: r.data.transaction.reference, balanceAfterMinor: r.data.transaction.balanceAfterMinor });
    setOverriding(null);
    toast(t("offline.sentToastOne"));
  };

  const actions = (o: SyncOp) => {
    const code = o.error?.code;
    const existing = (o.error?.details?.existing as { id?: string } | undefined)?.id;
    const similar = (o.error?.details?.candidates as { id: string; name: string }[] | undefined) ?? [];
    return (
      <div className="row2" style={{ flexWrap: "wrap" }}>
        {code === "UNCONFIRMED_OWNER" ? (
          <Button size="sm" onClick={() => void s.claimLegacy(o.operationId)}>
            {t("offline.claim")}
          </Button>
        ) : null}
        {code === "DUPLICATE_CUSTOMER" && existing ? (
          <>
            <LinkButton size="sm" variant="ghost" href={`/m/customers/${existing}`}>
              {t("offline.viewExisting")}
            </LinkButton>
            <Button size="sm" onClick={() => void s.useExistingCustomer(o.operationId, existing)}>
              {t("offline.useExisting")}
            </Button>
          </>
        ) : null}
        {code === "SIMILAR_CUSTOMER" ? (
          <>
            {similar.slice(0, 1).map((c) => (
              <Button key={c.id} size="sm" variant="ghost" onClick={() => void s.useExistingCustomer(o.operationId, c.id)}>
                {t("offline.useNamed", { name: c.name })}
              </Button>
            ))}
            <Button size="sm" onClick={() => void s.retry(o.operationId, { allowSimilar: true })}>
              {t("offline.createAnyway")}
            </Button>
          </>
        ) : null}
        {code === "CREDIT_LIMIT_EXCEEDED" && canOverride && o.accountId ? (
          <Button size="sm" onClick={() => setOverriding(o)}>
            {t("offline.override")}
          </Button>
        ) : null}
        {o.state === "failed" ||
        code === "INTERNAL" ||
        code === "ACCOUNT_INACTIVE" ||
        code === "CREDIT_LIMIT_EXCEEDED" ||
        code === "AMOUNT_EXCEEDS_BALANCE" ||
        // Suspension or a disabled feature can be lifted: the same operation may then be sent again.
        (code === "FORBIDDEN" && ["shop_suspended", "merchant_restricted", "feature_disabled"].includes(String(o.error?.details?.reason))) ? (
          <Button size="sm" variant="ghost" onClick={() => void s.retry(o.operationId)}>
            {t("offline.retry")}
          </Button>
        ) : null}
        <Button size="sm" variant="ghost" onClick={() => void s.cancel(o.operationId)}>
          {t("offline.discard")}
        </Button>
      </div>
    );
  };

  const attention = s.ops.filter((o) => o.state === "conflict" || o.state === "failed");
  const waiting = s.ops.filter((o) => o.state === "queued" || o.state === "syncing");
  const synced = s.ops.filter((o) => o.state === "synced");
  const waitingCustomers = waiting.filter((o) => o.kind === "createCustomer").length;
  const waitingTx = waiting.length - waitingCustomers;
  const plural = (n: number, one: TKey, many: TKey) => (n === 1 ? t(one) : t(many, { n }));

  return (
    <div className="scroll" style={{ gap: 14 }}>
      <div className="card pad" style={{ display: "flex", gap: 12, alignItems: "center" }} role="status" aria-live="polite">
        <span className={`ic-c ${attention.length ? "bg-err" : waiting.length ? "bg-sync" : "bg-pay"}`}>
          <Icon name={attention.length ? "alert" : waiting.length ? "clock" : "cloud"} />
        </span>
        <div className="grow">
          {waiting.length + attention.length === 0 ? <div className="t1">{t("offline.allSent")}</div> : null}
          {waitingTx ? <div className="t1">{plural(waitingTx, "offline.transactionsWaitingOne", "offline.transactionsWaiting")}</div> : null}
          {waitingCustomers ? <div className="t1">{plural(waitingCustomers, "offline.customersWaitingOne", "offline.customersWaiting")}</div> : null}
          {attention.length ? <div className="t1 c-err">{plural(attention.length, "offline.needsAttentionOne", "offline.needsAttentionN")}</div> : null}
          {s.lastSyncAt ? <div className="cap">{t("offline.lastSync", { when: formatWhen(s.lastSyncAt, locale) })}</div> : null}
        </div>
      </div>

      {s.blocked ? (
        <div className="banner bg-warn rounded" role="alert">
          <Icon name="alert" size={20} />
          <span className="grow">{s.blocked === "auth" ? t("offline.blockedAuth", { n: s.pendingCount }) : t("offline.blockedVersion")}</span>
        </div>
      ) : null}
      {s.blocked === "version" ? (
        <Button variant="ghost" onClick={() => window.location.reload()}>
          {t("offline.updateNow")}
        </Button>
      ) : null}
      {s.blocked === "auth" ? (
        <LinkButton variant="ghost" href="/welcome">
          {t("offline.signIn")}
        </LinkButton>
      ) : null}

      {attention.length ? (
        <>
          <h2 className="sec">
            {t("offline.needsReview")} · {attention.length}
          </h2>
          {attention.map((o) => (
            <div key={o.operationId} className="card" style={{ border: "2px solid var(--err)", overflow: "hidden" }}>
              {row(o)}
              <div className="stack-sm" style={{ padding: "0 16px 14px", gap: 10 }}>
                <p className="t2" style={{ margin: 0, color: "var(--ink)" }}>
                  {conflictMessage(o, t)}
                </p>
                <p className="cap" style={{ margin: 0 }}>
                  {o.kind === "createCustomer" ? t("offline.customerNotCreated") : t("offline.notPosted")}
                </p>
                {actions(o)}
              </div>
            </div>
          ))}
        </>
      ) : null}

      {waiting.length ? (
        <>
          <h2 className="sec">
            {t("offline.waiting")} · {waiting.length}
          </h2>
          <div className="list">{waiting.map(row)}</div>
        </>
      ) : null}

      {synced.length ? (
        <>
          <h2 className="sec">{t("offline.sentRecently")}</h2>
          <div className="list">
            {synced.map((o) => {
              const href = o.result?.transactionId ? `/m/tx/${o.result.transactionId}` : o.result?.accountId ? `/m/customers/${o.result.accountId}` : null;
              return href ? (
                <Link key={o.operationId} href={href} style={{ textDecoration: "none", color: "inherit" }} aria-label={o.kind === "createCustomer" ? t("offline.viewCustomer") : t("offline.viewReceipt")}>
                  {row(o)}
                </Link>
              ) : (
                row(o)
              );
            })}
          </div>
        </>
      ) : null}

      <p className="cap" style={{ margin: 0 }}>
        {t("offline.autoNote")}
      </p>
      {waiting.length ? (
        <Button variant="ghost" onClick={() => void s.flush({ force: true })} loading={s.syncing}>
          <Icon name="refresh" size={20} />
          {t("offline.retryNow")}
        </Button>
      ) : null}

      {overriding ? (
        <Sheet open onClose={() => setOverriding(null)} labelledBy="ovr-title" busy={busy}>
          <h2 className="h2" id="ovr-title">
            {t("offline.override")} · <Money minor={amount(overriding) ?? 0} locale={locale} />
          </h2>
          <ChipGroup
            label={t("confirm.overrideReason")}
            value={reasonChoice}
            onChange={setReasonChoice}
            options={[
              { value: "trusted", label: t("confirm.reasonTrusted") },
              { value: "exceptional", label: t("confirm.reasonExceptional") },
              { value: "other", label: t("confirm.reasonOther") },
            ]}
          />
          {reasonChoice === "other" ? <TextField label={t("confirm.reasonOtherLabel")} value={reasonText} onChange={(e) => setReasonText(e.target.value)} maxLength={200} /> : null}
          <Button variant="credit" onClick={() => void override()} loading={busy} disabled={!overrideReason}>
            {t("offline.override")}
          </Button>
        </Sheet>
      ) : null}
    </div>
  );
}
