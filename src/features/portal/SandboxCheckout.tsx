"use client";

import { useState } from "react";

/** DEVELOPMENT ONLY: the three outcomes a real checkout could produce. Not translated (developer tool). */
export function SandboxCheckout({ reference, status }: { reference: string; status: string }) {
  const [busy, setBusy] = useState(false);
  const finish = async (outcome: "succeeded" | "failed" | "cancelled") => {
    setBusy(true);
    const r = await fetch(`/api/dev/sandbox-pay/${reference}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ outcome }) });
    const j = (await r.json().catch(() => null)) as { data?: { returnUrl?: string } } | null;
    if (j?.data?.returnUrl) window.location.assign(j.data.returnUrl);
    else setBusy(false);
  };
  if (status !== "pending") return <p className="t2">Session already {status}.</p>;
  return (
    <div className="stack-sm" style={{ gap: 10 }}>
      <button type="button" className="btn b-pay" disabled={busy} onClick={() => void finish("succeeded")}>
        Simulate successful payment
      </button>
      <button type="button" className="btn b-ghost" disabled={busy} onClick={() => void finish("failed")}>
        Simulate declined payment
      </button>
      <button type="button" className="btn b-ghost" disabled={busy} onClick={() => void finish("cancelled")}>
        Customer cancels
      </button>
    </div>
  );
}
