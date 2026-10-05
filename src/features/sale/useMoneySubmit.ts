"use client";

import { useRouter } from "next/navigation";
import { useCallback, useState } from "react";
import { api, trackEvent } from "@/client/api";
import { flowElapsedMs } from "@/client/metrics";
import { useSync } from "@/client/offline/SyncProvider";
import type { ErrorCode } from "@/lib/errors";

/** Prefix of an account id that only exists on this device (customer created offline, Phase 6 §13). */
export const LOCAL_ACCOUNT_PREFIX = "local:";
export const isLocalAccount = (id: string | undefined) => Boolean(id?.startsWith(LOCAL_ACCOUNT_PREFIX));

interface Submit {
  kind: "credit" | "payment" | "cashSale";
  path: string;
  accountId?: string;
  body: {
    amountMinor: number;
    operationId: string;
    note?: string;
    method?: "cash";
    notify?: boolean;
    overrideLimit?: boolean;
    overrideReason?: string;
    deviceId?: string;
    clientRecordedAt?: string;
  };
  display: { customerName?: string; lastKnownBalanceMinor?: number };
  /** where to go once the server confirmed (receives the response) */
  onPosted: (data: unknown) => string;
}

/** Local-only outcomes the caller shows like a server refusal. */
export type SubmitErrorCode = ErrorCode | "OFFLINE_NOT_ALLOWED";

/**
 * Submits a money operation exactly once:
 * - the button stays locked while the request is in flight;
 * - success navigates to the receipt built from the server's response;
 * - a network failure or timeout stores the operation (same operation id,
 *   so a request that did reach the server can never post twice) in the
 *   device queue and shows "saved on this phone", never a fake balance;
 * - an operation for a customer created offline goes straight to the queue,
 *   linked to that creation;
 * - a business error is returned to the caller to display.
 */
export function useMoneySubmit() {
  const router = useRouter();
  const sync = useSync();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ code: SubmitErrorCode; details?: Record<string, unknown> } | null>(null);

  const queueIt = useCallback(
    async (s: Submit) => {
      const local = isLocalAccount(s.accountId);
      const op = await sync.enqueue({
        operationId: s.body.operationId,
        kind: s.kind,
        accountId: local ? undefined : s.accountId,
        dependsOn: local ? s.accountId!.slice(LOCAL_ACCOUNT_PREFIX.length) : undefined,
        // The owner over-limit override is never queued: the current limit decides at sync.
        body: {
          amountMinor: s.body.amountMinor,
          operationId: s.body.operationId,
          ...(s.body.note ? { note: s.body.note } : {}),
          ...(s.body.method ? { method: s.body.method } : {}),
          ...(s.body.notify !== undefined ? { notify: s.body.notify } : {}),
          clientRecordedAt: s.body.clientRecordedAt ?? new Date().toISOString(),
        },
        display: { ...s.display, amountMinor: s.body.amountMinor },
      });
      if (!op) {
        setBusy(false);
        setError({ code: "OFFLINE_NOT_ALLOWED" });
        return;
      }
      trackEvent("offline_transaction_queued", { flow: s.kind });
      router.replace(`/m/pending/${s.body.operationId}`);
    },
    [router, sync],
  );

  const submit = useCallback(
    async (s: Submit) => {
      if (busy) return;
      setBusy(true);
      setError(null);
      if (isLocalAccount(s.accountId)) return queueIt(s);
      const r = await api(s.path, { body: s.body });
      if (r.ok) {
        const ms = flowElapsedMs(s.kind);
        trackEvent("flow_completed", { flow: s.kind, ...(ms !== null ? { ms } : {}), replayed: r.status === "replayed" });
        router.replace(s.onPosted(r.data));
        router.refresh();
        return;
      }
      if (r.network) {
        // No answer (offline or timeout): the server may or may not have it.
        // Queued with the same operation id, the sync gets the posted result
        // back if it was applied, or applies it once if it was not (§20).
        sync.reportNetworkFailure();
        return queueIt(s);
      }
      setBusy(false);
      setError({ code: r.code, details: r.details });
    },
    [busy, router, sync, queueIt],
  );

  return { submit, busy, error, clearError: () => setError(null) };
}
