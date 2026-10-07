"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/client/api";
import { Button } from "@/components/ui/Button";
import { Switch, TextField } from "@/components/ui/Fields";
import { useI18n } from "@/i18n/client";
import type { TKey } from "@/i18n/translate";

const NEXT: Record<string, string[]> = { applied: ["review", "revoked"], review: ["approved", "revoked"], approved: ["sandbox", "revoked"], sandbox: ["active", "suspended", "revoked"], active: ["suspended", "revoked"], suspended: ["active", "sandbox", "revoked"], revoked: [] };
const REVIEW = ["business_purpose", "api_scopes", "data_requirements", "security_contact", "authentication", "webhook_security", "data_retention", "privacy", "incident_contact"] as const;

/**
 * One partner's review controls (network.manage). A client secret is shown here
 * ONCE, in the page only (never in a URL, toast or log), and is gone on reload.
 */
export function PartnerAdmin({ id, status, requested }: { id: string; status: string; requested: string[] }) {
  const { t } = useI18n();
  const router = useRouter();
  const [to, setTo] = useState(NEXT[status]?.[0] ?? "");
  const [reason, setReason] = useState("");
  const [scopes, setScopes] = useState<string[]>(requested);
  const [review, setReview] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [secret, setSecret] = useState<{ clientId?: string; clientSecret: string; installationId?: string } | null>(null);
  const submit = async (path: string, body: unknown) => {
    setBusy(true);
    setMsg(null);
    const r = await api<{ clientId?: string; clientSecret?: string; sandbox?: { installationId: string } }>(path, { body });
    setBusy(false);
    if (!r.ok) return setMsg(r.message ?? t(`errors.${r.code}` as TKey));
    if (r.data.clientSecret) setSecret({ clientId: r.data.clientId, clientSecret: r.data.clientSecret, installationId: r.data.sandbox?.installationId });
    setReason("");
    router.refresh();
  };
  if (!NEXT[status]?.length && !["sandbox", "active", "suspended"].includes(status)) return null;
  return (
    <div className="stack-sm" style={{ gap: 8 }}>
      {secret ? (
        <div className="banner bg-neutral rounded" role="status">
          <p style={{ margin: 0 }}>{t("anet.secretOnce")}</p>
          <code dir="ltr" style={{ wordBreak: "break-all" }}>client_id={secret.clientId} client_secret={secret.clientSecret}{secret.installationId ? ` installation_id=${secret.installationId}` : ""}</code>
        </div>
      ) : null}
      {NEXT[status]?.length ? (
        <>
          <label className="lbl" htmlFor={`to-${id}`}>{t("anet.moveTo")}</label>
          <select id={`to-${id}`} value={to} onChange={(e) => setTo(e.target.value)}>
            {NEXT[status]!.map((s) => <option key={s} value={s}>{t(`anet.st_${s}` as TKey)}</option>)}
          </select>
          {to === "approved" ? requested.map((s) => <Switch key={s} checked={scopes.includes(s)} label={s} onChange={(v) => setScopes(v ? [...scopes, s] : scopes.filter((x) => x !== s))} />) : null}
          {to === "active" ? REVIEW.map((r) => <Switch key={r} checked={review[r] === true} label={t(`anet.rv_${r}` as TKey)} onChange={(v) => setReview({ ...review, [r]: v })} />) : null}
          <TextField label={t("anet.reason")} value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
          <Button size="sm" variant={to === "revoked" || to === "suspended" ? "danger" : "ink"} loading={busy} disabled={reason.trim().length < 5} onClick={() => void submit(`/api/admin/network/partners/${id}`, { to, reason: reason.trim(), ...(to === "approved" ? { approvedScopes: scopes } : {}), ...(to === "active" ? { securityReview: review } : {}), confirm: true })}>
            {t("anet.apply")}
          </Button>
        </>
      ) : null}
      {["sandbox", "active", "suspended"].includes(status) ? (
        <Button size="sm" variant="ghost" loading={busy} onClick={() => { if (window.confirm(t("anet.rotateConfirm"))) void submit(`/api/admin/network/partners/${id}/rotate`, { confirm: true }); }}>
          {t("anet.rotate")}
        </Button>
      ) : null}
      {msg ? <p className="banner bg-err rounded" role="alert" style={{ margin: 0 }}>{msg}</p> : null}
    </div>
  );
}
