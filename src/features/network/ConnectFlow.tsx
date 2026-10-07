"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api } from "@/client/api";
import { Button } from "@/components/ui/Button";
import { TextField } from "@/components/ui/Fields";
import { useI18n } from "@/i18n/client";
import type { TKey } from "@/i18n/translate";

const KEY = "kredi.pendingConnect";
type Preview = { shop: { name: string; area: string | null }; alreadyCustomer: boolean };

/**
 * Connect to a shop (Phase 19 §15): the customer sees who receives what, types the
 * name the shop will see, and confirms. Nothing happens before "Confirm".
 * Signed-out visitors keep the token for this browser session only.
 */
export function ConnectFlow({ token, signedIn }: { token: string | null; signedIn: boolean }) {
  const { t } = useI18n();
  const router = useRouter();
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (!token) return;
    if (!signedIn) {
      try {
        sessionStorage.setItem(KEY, token);
      } catch {
        /* storage unavailable: the customer can scan again after signing in */
      }
      return;
    }
    void api<Preview>("/api/me/network/preview", { body: { token } }).then((r) => {
      if (r.ok) setPreview(r.data);
      else setError(r.network ? "NETWORK" : (r.code ?? "INTERNAL"));
    });
  }, [token, signedIn]);

  if (!token) return <p className="banner bg-err rounded" role="alert">{t("errors.NETWORK_INVITATION_INVALID")}</p>;
  if (!signedIn)
    return (
      <div className="stack-sm" style={{ gap: 12 }}>
        <p className="t2" style={{ margin: 0 }}>{t("cnet.signInFirst")}</p>
        <Link className="btn b-ink" href="/welcome">{t("cnet.signIn")}</Link>
      </div>
    );
  if (error) return <p className="banner bg-err rounded" role="alert">{t(`errors.${error}` as TKey)}</p>;
  if (!preview) return <p className="cap">{t("common.loading")}</p>;
  if (done)
    return (
      <div className="stack-sm" style={{ gap: 12 }}>
        <p className="banner bg-pay rounded" role="status" style={{ margin: 0 }}>{t("cnet.connected", { shop: preview.shop.name })}</p>
        <Link className="btn b-ink" href="/c">{t("cnet.toMyAccounts")}</Link>
      </div>
    );
  return (
    <div className="stack-sm" style={{ gap: 12 }}>
      <h2 className="h2" style={{ margin: 0 }}>{preview.shop.name}</h2>
      {preview.shop.area ? <p className="cap" style={{ margin: 0 }}>{preview.shop.area}</p> : null}
      {preview.alreadyCustomer ? <p className="t2" style={{ margin: 0 }}>{t("cnet.alreadyCustomer")}</p> : null}
      <div className="card pad stack-sm">
        <p className="lbl" style={{ margin: 0 }}>{t("cnet.willShare")}</p>
        <ul style={{ margin: 0, paddingInlineStart: 18 }}>
          <li>{t("cnet.shareName")}</li>
          <li>{t("cnet.sharePhone")}</li>
        </ul>
        <p className="lbl" style={{ margin: 0 }}>{t("cnet.neverShare")}</p>
        <ul style={{ margin: 0, paddingInlineStart: 18 }}>
          <li>{t("cnet.neverOther")}</li>
        </ul>
        <p className="cap" style={{ margin: 0 }}>{t("cnet.revokeAnytime")}</p>
      </div>
      <TextField label={t("cnet.yourName")} help={t("cnet.yourNameHelp")} value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
      <Button
        variant="pay"
        loading={busy}
        disabled={name.trim().length < 2}
        onClick={async () => {
          setBusy(true);
          const r = await api("/api/me/network/accept", { body: { token, displayName: name.trim() } });
          setBusy(false);
          if (r.ok) {
            try {
              sessionStorage.removeItem(KEY);
            } catch {
              /* ignore */
            }
            setDone(true);
            router.refresh();
          } else setError(r.network ? "NETWORK" : (r.code ?? "INTERNAL"));
        }}
      >
        {t("cnet.confirm")}
      </Button>
      <Link className="btn b-text" href="/c">{t("common.cancel")}</Link>
    </div>
  );
}

/** On the customer home: offers to finish a connection started before signing in. */
export function PendingConnect() {
  const { t } = useI18n();
  const [token, setToken] = useState<string | null>(null);
  useEffect(() => {
    let v: string | null = null;
    try {
      v = sessionStorage.getItem(KEY);
    } catch {}
    setToken(v); // eslint-disable-line react-hooks/set-state-in-effect -- read session storage once after hydration
  }, []);
  if (!token) return null;
  return (
    <Link className="banner bg-neutral rounded" href={`/connect?t=${encodeURIComponent(token)}`} style={{ display: "block" }}>
      {t("cnet.continue")}
    </Link>
  );
}
