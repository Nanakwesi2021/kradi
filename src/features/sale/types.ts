/** Account as the client sees it. Balances are server values, display-only on the client. */
export interface AccountView {
  id: string;
  name: string;
  phone: string;
  balanceMinor: number;
  creditLimitMinor: number | null;
  status: "active" | "suspended" | "closed";
  label: "up_to_date" | "settled" | "near_limit" | "limit_reached" | "over_limit" | "overdue" | "suspended";
  lastPaymentAt: string | null;
}

export interface LedgerResultView {
  transaction: { id: string; reference: string; balanceAfterMinor: number };
  account: { id: string; name: string; balanceMinor: number; creditLimitMinor: number | null };
  previousBalanceMinor: number;
  replayed: boolean;
}
