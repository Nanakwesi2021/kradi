import Link from "next/link";
import type { ReactNode } from "react";
import type { Locale } from "@/i18n/config";
import { translator } from "@/i18n/translate";
import { formatMoney } from "@/lib/money";
import { formatDay, formatTime, formatWhen } from "@/lib/dates";
import { Badge } from "./Badge";
import { Icon, type IconName } from "./Icon";
import { Money } from "./Money";

export type AccountLabel = "up_to_date" | "settled" | "near_limit" | "limit_reached" | "over_limit" | "overdue" | "suspended";

export function AccountBadge({ label, locale }: { label: AccountLabel; locale: Locale }) {
  const t = translator(locale);
  switch (label) {
    case "overdue":
      return <Badge tone="err" icon="clock">{t("status.overdue")}</Badge>;
    case "over_limit":
      return <Badge tone="err" icon="alert">{t("status.overLimit")}</Badge>;
    case "limit_reached":
      return <Badge tone="err" icon="alert">{t("status.limitReached")}</Badge>;
    case "settled":
      return <Badge tone="pay" icon="check">{t("status.settled")}</Badge>;
    case "near_limit":
      return <Badge tone="warn" icon="alert">{t("status.nearLimit")}</Badge>;
    case "suspended":
      return <Badge tone="neutral" icon="pause">{t("status.suspended")}</Badge>;
    default:
      return null;
  }
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const chars = parts.length > 1 ? [parts[0]![0], parts[parts.length - 1]![0]] : [parts[0]?.[0], parts[0]?.[1]];
  return chars.filter(Boolean).join("").toUpperCase();
}

export function CustomerRow({
  href,
  onSelect,
  name,
  sub,
  balanceMinor,
  right,
  locale,
}: {
  href?: string;
  onSelect?: () => void;
  name: string;
  sub: ReactNode;
  balanceMinor?: number;
  right?: ReactNode;
  locale: Locale;
}) {
  const inner = (
    <>
      <span className="av" aria-hidden="true">
        {initials(name)}
      </span>
      <div className="grow">
        <div className="t1">{name}</div>
        <div className="cap">{sub}</div>
      </div>
      {balanceMinor !== undefined ? (
        <div className="end">
          <Money minor={balanceMinor} locale={locale} className="t1" />
          {right ? <div style={{ marginTop: 2 }}>{right}</div> : null}
        </div>
      ) : (
        right
      )}
    </>
  );
  if (href) {
    return (
      <Link className="row" href={href}>
        {inner}
      </Link>
    );
  }
  return (
    <button type="button" className="row" onClick={onSelect}>
      {inner}
    </button>
  );
}

export interface TxRowData {
  id: string;
  type: "credit" | "payment" | "reversal" | "adjustment";
  amountMinor: number;
  effectMinor: number;
  balanceAfterMinor?: number;
  occurredAt: string;
  note?: string | null;
  paymentMethod?: string | null;
  actorName?: string | null;
  reversedById?: string | null;
  reversesType?: string | null;
  reversesOccurredAt?: string | null;
  accountName?: string;
  pending?: boolean;
  rejected?: boolean;
  disputed?: boolean;
}

const KIND: Record<TxRowData["type"], { tone: "credit" | "pay" | "neutral" | "warn"; icon: IconName; color: string }> = {
  credit: { tone: "credit", icon: "up", color: "c-credit" },
  payment: { tone: "pay", icon: "down", color: "c-pay" },
  reversal: { tone: "neutral", icon: "undo", color: "" },
  adjustment: { tone: "warn", icon: "sliders", color: "c-warn" },
};

/**
 * One ledger line: type tile (icon), title, time + author, signed amount,
 * balance after. Direction is carried by icon, sign, word and colour together.
 */
export function TxRow({
  tx,
  locale,
  title,
  href,
  showDay,
  afterLabel,
  onSelect,
}: {
  onSelect?: () => void;
  tx: TxRowData;
  locale: Locale;
  /** defaults to the transaction type word (+ note) */
  title?: string;
  href?: string;
  showDay?: boolean;
  afterLabel?: "merchant" | "customer";
}) {
  const t = translator(locale);
  const k = KIND[tx.type];
  const struck = Boolean(tx.reversedById);
  const typeWord = t(`tx.${tx.type}`);
  const defaultTitle =
    tx.type === "reversal" && tx.reversesType && tx.reversesOccurredAt
      ? t("tx.correctionOf", { type: t(`tx.${tx.reversesType as "credit"}`).toLowerCase(), date: formatDay(tx.reversesOccurredAt, locale) })
      : tx.note
        ? `${typeWord} · ${tx.note}`
        : tx.paymentMethod
          ? `${typeWord} · ${t(`tx.${tx.paymentMethod as "cash"}`)}`
          : typeWord;
  const when = showDay ? formatWhen(tx.occurredAt, locale) : formatTime(tx.occurredAt);
  const sub = [when, tx.actorName].filter(Boolean).join(" · ");
  const sign = tx.effectMinor >= 0 ? "+" : "-";
  const inner = (
    <>
      <span className={`ic-c bg-${k.tone}`}>
        <Icon name={k.icon} size={20} stroke={2.2} />
      </span>
      <div className="grow">
        <div className={`t1${struck ? " struck" : ""}`}>
          <span className="sr-only">{typeWord}: </span>
          {title ?? defaultTitle}
        </div>
        <div className="cap">{sub}</div>
        {struck || tx.pending || tx.rejected || tx.disputed ? (
          <div className="chips" style={{ marginTop: 4, gap: 4 }}>
            {struck ? <Badge tone="neutral">{t("status.reversed")}</Badge> : null}
            {tx.pending ? <Badge tone="sync" icon="clock">{t("status.pending")}</Badge> : null}
            {tx.rejected ? <Badge tone="err" icon="x">{t("status.rejected")}</Badge> : null}
            {tx.disputed ? <Badge tone="warn" icon="flag">{t("cust.disputed")}</Badge> : null}
          </div>
        ) : null}
      </div>
      <div className="end">
        <Money minor={tx.amountMinor} locale={locale} sign={sign} className={`t1 ${struck ? "struck" : k.color}`} />
        {/* A correction with a new amount passes through an intermediate balance that can be
            below zero for an instant (reversal, then replacement, same transaction). Balances
            are never negative (D-11), so a negative figure is never shown: the next line
            carries the real balance. */}
        {tx.balanceAfterMinor !== undefined && tx.balanceAfterMinor >= 0 ? (
          <div className="cap">
            {afterLabel === "customer"
              ? t("tx.customerOwesAfter", { amount: formatMoney(tx.balanceAfterMinor, locale) })
              : t("tx.balanceAfter", { amount: formatMoney(tx.balanceAfterMinor, locale) })}
          </div>
        ) : null}
      </div>
    </>
  );
  if (href) {
    return (
      <Link className="row" href={href}>
        {inner}
      </Link>
    );
  }
  if (onSelect) {
    return (
      <button type="button" className="row" onClick={onSelect} aria-haspopup="dialog">
        {inner}
      </button>
    );
  }
  return <div className="row static">{inner}</div>;
}
