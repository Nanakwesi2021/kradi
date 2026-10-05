"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { api } from "@/client/api";
import { Button } from "@/components/ui/Button";
import { Sheet } from "@/components/ui/Sheet";
import { useToast } from "@/components/ui/Toast";
import { useI18n } from "@/i18n/client";
import { parseAmountToMinor } from "@/lib/money";
import { LOCALE_META } from "@/i18n/config";

export interface ActionField {
  name: string;
  label: string;
  type: "text" | "textarea" | "select" | "amount" | "phone" | "checkbox";
  options?: { value: string; label: string }[];
  required?: boolean;
  initial?: string;
}

/**
 * Every admin action that changes something (Phase 7 §52–53): a dialog that
 * states the consequences, asks for a reason, and for high-impact actions an
 * explicit confirmation. If the server answers REAUTH_REQUIRED, the admin
 * proves possession of their phone again (step-up) and the action is retried.
 * The server enforces all of it; this only explains.
 */
export function AdminAction({
  label,
  title,
  consequence,
  path,
  method = "POST",
  body: staticBody,
  fields = [],
  reason = true,
  confirm = false,
  danger = false,
  done,
  next,
  size = "sm",
}: {
  label: string;
  title: string;
  consequence?: string;
  path: string;
  method?: "POST" | "PUT" | "PATCH";
  body?: Record<string, unknown>;
  fields?: ActionField[];
  reason?: boolean;
  confirm?: boolean;
  danger?: boolean;
  done: string;
  /** where to go after success: a path (e.g. "/admin/incidents/:id") or a resolver (default: refresh in place) */
  next?: string | ((data: unknown) => string | null);
  size?: "sm" | "md";
}) {
  const { t, locale } = useI18n();
  const toast = useToast();
  const router = useRouter();
  const uid = useId();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(fields.map((f) => [f.name, f.initial ?? ""])));
  const [why, setWhy] = useState("");
  const [sure, setSure] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stepUp, setStepUp] = useState<"none" | "needed" | "sent">("none");
  const [code, setCode] = useState("");

  const reasonOk = !reason || why.trim().length >= 5;
  const fieldsOk = fields.every((f) => !f.required || (f.type === "checkbox" ? true : (values[f.name] ?? "").trim().length > 0));
  const ready = reasonOk && fieldsOk && (!confirm || sure);

  const payload = () => {
    const b: Record<string, unknown> = { ...staticBody };
    for (const f of fields) {
      const v = values[f.name] ?? "";
      if (f.type === "checkbox") b[f.name] = v === "true";
      else if (f.type === "amount") {
        if (v.trim()) b[f.name] = parseAmountToMinor(v) ?? -1;
      } else if (v.trim()) b[f.name] = v.trim();
    }
    if (reason) b.reason = why.trim();
    if (confirm) b.confirm = sure;
    return b;
  };

  const submit = async () => {
    setBusy(true);
    setError(null);
    const r = await api(path, { method, body: payload() });
    setBusy(false);
    if (r.ok) {
      toast(done);
      setOpen(false);
      const to = typeof next === "function" ? next(r.data) : typeof next === "string" ? next.replace(":id", String((r.data as { id?: string })?.id ?? "")) : null;
      if (to) router.push(to);
      else router.refresh();
      return;
    }
    if (r.code === "REAUTH_REQUIRED") {
      setStepUp("needed");
      return;
    }
    const detail = (r.details?.reason as string | undefined) ?? (r.fields ? Object.keys(r.fields).join(", ") : "");
    setError(`${r.message ?? t(`errors.${r.code}`)}${detail ? ` (${detail})` : ""}`);
  };

  const sendCode = async () => {
    setBusy(true);
    const r = await api("/api/admin/step-up/request", { body: {} });
    setBusy(false);
    if (r.ok) setStepUp("sent");
    else setError(r.message ?? t(`errors.${r.code}`));
  };
  const verify = async () => {
    setBusy(true);
    const r = await api("/api/admin/step-up", { body: { code } });
    setBusy(false);
    if (!r.ok) {
      setError(r.message ?? t(`errors.${r.code}`));
      return;
    }
    setStepUp("none");
    setCode("");
    await submit();
  };

  const titleId = `${uid}-title`;
  return (
    <>
      <button type="button" className={`btn ${danger ? "b-danger" : "b-ghost"} ${size === "sm" ? "sm" : ""}`} onClick={() => setOpen(true)}>
        {label}
      </button>
      {open ? (
        <Sheet open onClose={() => !busy && setOpen(false)} labelledBy={titleId} role={danger ? "alertdialog" : "dialog"} busy={busy}>
          <h2 className="h2" id={titleId}>
            {title}
          </h2>
          {consequence ? <p className="t2" style={{ margin: 0 }}>{consequence}</p> : null}
          {stepUp === "none" ? (
            <>
              {fields.map((f) => (
                <label key={f.name} className="adm-filter">
                  <span className="cap">{f.label}</span>
                  {f.type === "select" ? (
                    <select className="adm-input" value={values[f.name]} onChange={(e) => setValues({ ...values, [f.name]: e.target.value })}>
                      {f.options!.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  ) : f.type === "textarea" ? (
                    <textarea className="adm-input" rows={3} maxLength={2000} value={values[f.name]} onChange={(e) => setValues({ ...values, [f.name]: e.target.value })} />
                  ) : f.type === "checkbox" ? (
                    <input type="checkbox" checked={values[f.name] === "true"} onChange={(e) => setValues({ ...values, [f.name]: String(e.target.checked) })} />
                  ) : (
                    <input
                      className="adm-input"
                      inputMode={f.type === "amount" ? "decimal" : f.type === "phone" ? "tel" : undefined}
                      dir={f.type === "amount" || f.type === "phone" ? "ltr" : undefined}
                      value={values[f.name]}
                      placeholder={f.type === "amount" ? `0${LOCALE_META[locale].money.decimal}00` : undefined}
                      onChange={(e) => setValues({ ...values, [f.name]: e.target.value })}
                    />
                  )}
                </label>
              ))}
              {reason ? (
                <label className="adm-filter">
                  <span className="cap">{t("admin.reasonLabel")}</span>
                  <textarea className="adm-input" rows={2} maxLength={500} value={why} onChange={(e) => setWhy(e.target.value)} aria-describedby={`${uid}-rh`} />
                  <span className="cap" id={`${uid}-rh`}>
                    {t("admin.reasonHelp")}
                  </span>
                </label>
              ) : null}
              {confirm ? (
                <label className="adm-check">
                  <input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} />
                  <span>{t("admin.confirmCheck")}</span>
                </label>
              ) : null}
            </>
          ) : (
            <div className="stack-sm" role="group" aria-label={t("admin.stepUpTitle")}>
              <p className="banner bg-warn rounded" role="alert" style={{ margin: 0 }}>
                {t("errors.REAUTH_REQUIRED")}
              </p>
              {stepUp === "needed" ? (
                <Button size="sm" onClick={() => void sendCode()} loading={busy}>
                  {t("admin.stepUpSend")}
                </Button>
              ) : (
                <>
                  <label className="adm-filter">
                    <span className="cap">{t("admin.stepUpCode")}</span>
                    <input className="adm-input num" inputMode="numeric" autoComplete="one-time-code" maxLength={6} dir="ltr" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
                  </label>
                  <Button size="sm" onClick={() => void verify()} loading={busy} disabled={code.length !== 6}>
                    {t("admin.stepUpVerify")}
                  </Button>
                </>
              )}
            </div>
          )}
          {error ? (
            <p className="banner bg-err rounded" role="alert" style={{ margin: 0 }}>
              {error}
            </p>
          ) : null}
          {stepUp === "none" ? (
            <div className="row2">
              <Button variant={danger ? "credit" : "ink"} onClick={() => void submit()} loading={busy} disabled={!ready}>
                {label}
              </Button>
              <Button variant="ghost" onClick={() => setOpen(false)} disabled={busy}>
                {t("common.cancel")}
              </Button>
            </div>
          ) : null}
        </Sheet>
      ) : null}
    </>
  );
}

/** Small client helper: run reconciliation and refresh (no reason needed: it only reads and records findings). */
export function RunButton({ label, path, done }: { label: string; path: string; done: string }) {
  const { t } = useI18n();
  const toast = useToast();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      size="sm"
      variant="ghost"
      loading={busy}
      onClick={async () => {
        setBusy(true);
        const r = await api(path, { body: {} });
        setBusy(false);
        toast(r.ok ? done : (r.message ?? t(`errors.${r.code}`)), r.ok ? undefined : "error");
        router.refresh();
      }}
    >
      {label}
    </Button>
  );
}
