"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { api } from "@/client/api";
import { Button } from "@/components/ui/Button";
import { Switch, TextField } from "@/components/ui/Fields";
import { useToast } from "@/components/ui/Toast";
import { useI18n } from "@/i18n/client";
import type { TKey } from "@/i18n/translate";

const SCOPES = ["customers:read", "customers:write", "payments:write", "sales:write"] as const;
const scopeKey = (s: string) => `dev.scope_${s.replace(":", "_")}` as TKey;

/** Shows a secret once, with a copy button; it is not kept anywhere on the client. */
function OneTimeSecret({ value, note, onDone }: { value: string; note: string; onDone: () => void }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  return (
    <div className="card pad stack-sm" role="status">
      <div className="msg ok">{note}</div>
      <code dir="ltr" style={{ display: "block", padding: 12, wordBreak: "break-all", borderRadius: 8, background: "var(--bg-sunken, rgba(0,0,0,.05))" }}>
        {value}
      </code>
      <div className="row" style={{ gap: 8 }}>
        <Button
          variant="ghost"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(value);
              setCopied(true);
            } catch {
              setCopied(false);
            }
          }}
        >
          {copied ? t("dev.copied") : t("dev.copy")}
        </Button>
        <Button onClick={onDone}>{t("common.done")}</Button>
      </div>
    </div>
  );
}

function useFail() {
  const { t } = useI18n();
  const toast = useToast();
  return (r: { code: string; message?: string; fields?: Record<string, string> }) => {
    const f = Object.values(r.fields ?? {})[0];
    toast(f && /too_many/.test(f) ? t("dev.err_limit") : f ? t("dev.err_url") : (r.message ?? t(`errors.${r.code}` as TKey)), "error");
  };
}

export function CreateKeyForm() {
  const { t } = useI18n();
  const fail = useFail();
  const router = useRouter();
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<string[]>(["customers:read", "payments:write"]);
  const [busy, setBusy] = useState(false);
  const [key, setKey] = useState<string | null>(null);
  if (key) return <OneTimeSecret value={key} note={t("dev.keyOnce")} onDone={() => (setKey(null), router.refresh())} />;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    const r = await api<{ key: string }>("/api/m/developers/keys", { body: { name, scopes } });
    setBusy(false);
    if (!r.ok) return fail(r);
    setName("");
    setKey(r.data.key);
  };
  return (
    <form className="card pad stack-sm" onSubmit={submit}>
      <TextField label={t("dev.keyName")} placeholder={t("dev.keyNamePh")} value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={60} />
      <div className="lbl">{t("dev.scopes")}</div>
      {SCOPES.map((s) => (
        <Switch key={s} label={t(scopeKey(s))} checked={scopes.includes(s)} onChange={(on) => setScopes((x) => (on ? [...x, s] : x.filter((y) => y !== s)))} />
      ))}
      <Button type="submit" loading={busy} disabled={!scopes.length || name.trim().length < 2}>
        {t("dev.createKey")}
      </Button>
    </form>
  );
}

export function RevokeKeyButton({ id }: { id: string }) {
  const { t } = useI18n();
  const fail = useFail();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      variant="danger"
      size="sm"
      loading={busy}
      onClick={async () => {
        if (!window.confirm(t("dev.revokeConfirm"))) return;
        setBusy(true);
        const r = await api(`/api/m/developers/keys/${id}/revoke`, { body: {} });
        setBusy(false);
        if (!r.ok) return fail(r);
        router.refresh();
      }}
    >
      {t("dev.revoke")}
    </Button>
  );
}

export function CreateWebhookForm() {
  const { t } = useI18n();
  const fail = useFail();
  const router = useRouter();
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  if (secret) return <OneTimeSecret value={secret} note={t("dev.secretOnce")} onDone={() => (setSecret(null), router.refresh())} />;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    const r = await api<{ secret: string }>("/api/m/developers/webhooks", { body: { url, events: ["*"] } });
    setBusy(false);
    if (!r.ok) return fail(r);
    setUrl("");
    setSecret(r.data.secret);
  };
  return (
    <form className="card pad stack-sm" onSubmit={submit}>
      <TextField label={t("dev.url")} type="url" inputMode="url" dir="ltr" placeholder={t("dev.urlPh")} value={url} onChange={(e) => setUrl(e.target.value)} required maxLength={500} />
      <Button type="submit" loading={busy} disabled={!url.startsWith("https://")}>
        {t("dev.addWebhook")}
      </Button>
    </form>
  );
}

export function WebhookToggle({ id, status }: { id: string; status: string }) {
  const { t } = useI18n();
  const fail = useFail();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const next = status === "disabled" ? "active" : "disabled";
  return (
    <Button
      variant="ghost"
      size="sm"
      loading={busy}
      onClick={async () => {
        setBusy(true);
        const r = await api(`/api/m/developers/webhooks/${id}`, { method: "PATCH", body: { status: next } });
        setBusy(false);
        if (!r.ok) return fail(r);
        router.refresh();
      }}
    >
      {next === "active" ? t("dev.enable") : t("dev.disable")}
    </Button>
  );
}

export function DeliveryAction({ id, mode }: { id: string; mode: "retry" | "replay" }) {
  const { t } = useI18n();
  const fail = useFail();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      variant="ghost"
      size="sm"
      loading={busy}
      onClick={async () => {
        setBusy(true);
        const r = await api(`/api/m/developers/deliveries/${id}/retry`, { body: { mode } });
        setBusy(false);
        if (!r.ok) return fail(r);
        router.refresh();
      }}
    >
      {mode === "retry" ? t("dev.retry") : t("dev.replay")}
    </Button>
  );
}
