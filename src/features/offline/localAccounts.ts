"use client";

import { useSync } from "@/client/offline/SyncProvider";
import type { SyncOp } from "@/client/offline/model";
import type { AccountView } from "@/features/sale/types";
import { LOCAL_ACCOUNT_PREFIX } from "@/features/sale/useMoneySubmit";

/**
 * Customers created on this phone and not yet confirmed (Phase 6 §12–13).
 * Their id is `local:<operationId>` until the server answers; operations for
 * them wait on that creation and are sent right after it.
 */
export function localAccountView(op: SyncOp, defaultLimitMinor: number | null): AccountView {
  const limit = op.body.creditLimitMinor;
  return {
    id: LOCAL_ACCOUNT_PREFIX + op.operationId,
    name: String(op.body.name ?? ""),
    phone: String(op.body.phone ?? ""),
    balanceMinor: 0,
    creditLimitMinor: typeof limit === "number" || limit === null ? limit : defaultLimitMinor,
    status: "active",
    label: "settled",
    lastPaymentAt: null,
  };
}

export function useLocalAccounts(defaultLimitMinor: number | null): AccountView[] {
  const { ops } = useSync();
  return ops
    .filter((o) => o.kind === "createCustomer" && (o.state === "queued" || o.state === "syncing" || o.state === "conflict" || o.state === "failed"))
    .map((o) => localAccountView(o, defaultLimitMinor));
}
