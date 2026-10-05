/**
 * Moroccan mobile numbers. Stored in E.164 (+212 followed by 9 digits starting
 * with 6 or 7). Landlines (05…) are rejected because they cannot receive the
 * SMS codes and receipts the product depends on.
 */
const E164_MA_MOBILE = /^\+212[67]\d{8}$/;

export function normalizeMoroccanMobile(input: string): string | null {
  let d = input.replace(/[\s.\-()  ]/g, "");
  if (d.startsWith("00")) d = `+${d.slice(2)}`;
  if (d.startsWith("+212")) d = d.slice(4);
  else if (d.startsWith("212") && d.length === 12) d = d.slice(3);
  if (d.startsWith("0")) d = d.slice(1);
  if (!/^\d{9}$/.test(d)) return null;
  const e164 = `+212${d}`;
  return E164_MA_MOBILE.test(e164) ? e164 : null;
}

export function isE164MoroccanMobile(v: string): boolean {
  return E164_MA_MOBILE.test(v);
}

/** "+212661982214" → "06 61 98 22 14" */
export function formatPhoneDisplay(e164: string): string {
  const local = `0${e164.replace(/^\+212/, "")}`;
  return local.replace(/^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/, "$1 $2 $3 $4 $5");
}

/** "+212661982214" → "06 •• •• 22 14" */
export function maskPhone(e164: string): string {
  const parts = formatPhoneDisplay(e164).split(" ");
  return [parts[0], "••", "••", parts[3], parts[4]].join(" ");
}
