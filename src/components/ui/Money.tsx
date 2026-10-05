import { moneyAriaLabel, moneyParts } from "@/lib/money";
import { LOCALE_META, type Locale } from "@/i18n/config";

/**
 * Every amount on screen goes through these two components (and the single
 * formatter in lib/money). Wrapped in <bdi dir="ltr"> so Arabic never
 * reorders "148,00 درهم". The decimal mark is the language's (148.00 in English).
 */
export function Money({
  minor,
  locale,
  signed,
  sign,
  className,
  currency = true,
}: {
  minor: number;
  locale: Locale;
  signed?: boolean;
  sign?: "+" | "-";
  className?: string;
  currency?: boolean;
}) {
  const p = moneyParts(minor, locale, { signed, forceSign: sign });
  return (
    <bdi dir="ltr" className={`num ${className ?? ""}`} aria-label={moneyAriaLabel(sign === "-" ? -Math.abs(minor) : minor, locale, signed || sign === "+")}>
      {p.sign}
      {p.whole}
      {LOCALE_META[locale].money.decimal}
      {p.decimals}
      {currency ? ` ${p.currency}` : ""}
    </bdi>
  );
}

/** Hero amount: decimals and currency at 60 %. */
export function BigMoney({
  minor,
  locale,
  sign,
  className = "amtbig",
}: {
  minor: number;
  locale: Locale;
  sign?: "+" | "-";
  className?: string;
}) {
  const p = moneyParts(minor, locale, { forceSign: sign });
  return (
    <bdi dir="ltr" className={`num ${className}`} aria-label={moneyAriaLabel(sign === "-" ? -Math.abs(minor) : minor, locale, sign === "+")}>
      {p.sign}
      {p.whole}
      <span className="dec">
        {LOCALE_META[locale].money.decimal}
        {p.decimals} {p.currency}
      </span>
    </bdi>
  );
}
