"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { api } from "@/client/api";
import { Button } from "@/components/ui/Button";
import { TextField } from "@/components/ui/Fields";
import { Icon } from "@/components/ui/Icon";
import { useI18n } from "@/i18n/client";
import { formatPhoneDisplay, normalizeMoroccanMobile } from "@/lib/phone";
import type { ErrorCode } from "@/lib/errors";

const RESEND_SECONDS = 60;

/** Phone → OTP (M02, M03, C01). WebOTP autofills the code on Android Chrome. */
export function LoginFlow({ intent, termsText }: { intent: "merchant" | "customer"; termsText: string }) {
  const { t } = useI18n();
  const router = useRouter();
  const [step, setStep] = useState<"phone" | "code">("phone");
  const [phone, setPhone] = useState("");
  const [e164, setE164] = useState<string | null>(null);
  const [digits, setDigits] = useState<string[]>(["", "", "", "", "", ""]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [resendIn, setResendIn] = useState(0);
  const inputs = useRef<(HTMLInputElement | null)[]>([]);

  const errorText = (code: ErrorCode, details?: Record<string, unknown>) =>
    code === "OTP_INVALID" && typeof details?.attemptsLeft === "number"
      ? `${t("errors.OTP_INVALID")} (${details.attemptsLeft})`
      : t(`errors.${code}`);

  useEffect(() => {
    if (resendIn <= 0) return;
    const id = setTimeout(() => setResendIn((s) => s - 1), 1000);
    return () => clearTimeout(id);
  }, [resendIn]);

  const requestCode = async () => {
    const n = normalizeMoroccanMobile(phone);
    if (!n) {
      setFieldError(t("validation.phone"));
      return;
    }
    setFieldError(null);
    setError(null);
    setBusy(true);
    const r = await api("/api/auth/request-otp", { body: { phone: n } });
    setBusy(false);
    if (!r.ok) {
      setError(errorText(r.code));
      return;
    }
    setE164(n);
    setStep("code");
    setResendIn(RESEND_SECONDS);
    setDigits(["", "", "", "", "", ""]);
  };

  const verify = async (code: string) => {
    if (!e164 || busy) return;
    setBusy(true);
    setError(null);
    const r = await api<{ next: string }>("/api/auth/verify-otp", { body: { phone: e164, code, intent } });
    if (!r.ok) {
      setBusy(false);
      setError(errorText(r.code, r.details));
      setDigits(["", "", "", "", "", ""]);
      inputs.current[0]?.focus();
      return;
    }
    router.replace(r.data.next);
    router.refresh();
  };

  // Android WebOTP: fills the code from the SMS when the message format allows it.
  useEffect(() => {
    if (step !== "code" || !("OTPCredential" in window)) return;
    const ac = new AbortController();
    navigator.credentials
      .get({ otp: { transport: ["sms"] }, signal: ac.signal } as CredentialRequestOptions)
      .then((cred) => {
        const code = (cred as unknown as { code?: string } | null)?.code;
        if (code && /^\d{6}$/.test(code)) {
          setDigits(code.split(""));
          void verify(code);
        }
      })
      .catch(() => {});
    return () => ac.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run once per code step
  }, [step]);

  const setDigit = (i: number, v: string) => {
    const clean = v.replace(/\D/g, "");
    if (clean.length > 1) {
      // Paste of the whole code.
      const all = clean.slice(0, 6).split("");
      const next = ["", "", "", "", "", ""].map((_, k) => all[k] ?? "");
      setDigits(next);
      if (all.length === 6) void verify(all.join(""));
      else inputs.current[all.length]?.focus();
      return;
    }
    const next = [...digits];
    next[i] = clean;
    setDigits(next);
    if (clean && i < 5) inputs.current[i + 1]?.focus();
    if (next.every((d) => d)) void verify(next.join(""));
  };

  if (step === "phone") {
    return (
      <form
        className="stack"
        style={{ flex: 1 }}
        onSubmit={(e) => {
          e.preventDefault();
          void requestCode();
        }}
        noValidate
      >
        <div className="scroll" style={{ paddingTop: 72, gap: 24 }}>
          <div className="stack-sm">
            <p className="cap" style={{ margin: 0 }}>
              {t("auth.step", { n: 1 })}
            </p>
            <h1 className="h1">{t("auth.phoneTitle")}</h1>
            <p className="p">{t("auth.phoneHelp")}</p>
          </div>
          <TextField
            label={t("auth.phoneLabel")}
            prefix="+212"
            inputMode="tel"
            type="tel"
            autoComplete="tel-national"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            help={t("auth.phoneExample")}
            error={fieldError}
            autoFocus
            className="num"
          />
          {error ? (
            <p className="banner bg-err rounded" role="alert">
              <Icon name="alert" size={20} />
              {error}
            </p>
          ) : null}
        </div>
        <div className="foot">
          <Button type="submit" loading={busy} loadingLabel={t("common.sending")}>
            {t("auth.sendCode")}
          </Button>
          <p className="cap" style={{ textAlign: "center", margin: 0 }}>
            {termsText}
          </p>
        </div>
      </form>
    );
  }

  const sentTo = t("auth.codeSentTo", { phone: "\u0000" }).split("\u0000");
  return (
    <form
      className="stack"
      style={{ flex: 1 }}
      onSubmit={(e) => {
        e.preventDefault();
        void verify(digits.join(""));
      }}
      noValidate
    >
      <header className="top">
        <button type="button" className="ib" onClick={() => setStep("phone")} aria-label={t("common.back")}>
          <Icon name="back" />
        </button>
      </header>
      <div className="scroll" style={{ paddingTop: 8, gap: 24 }}>
        <div className="stack-sm">
          <p className="cap" style={{ margin: 0 }}>
            {t("auth.step", { n: 2 })}
          </p>
          <h1 className="h1">{t("auth.codeTitle")}</h1>
          <p className="p">
            {sentTo[0]}
            <bdi dir="ltr" className="num">
              {e164 ? formatPhoneDisplay(e164) : ""}
            </bdi>
            {sentTo[1]}{" "}
            <button type="button" className="btn b-text" style={{ display: "inline", minHeight: 0, width: "auto", padding: 0 }} onClick={() => setStep("phone")}>
              {t("auth.changeNumber")}
            </button>
          </p>
        </div>
        <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
          <legend className="sr-only">{t("auth.codeLabel")}</legend>
          <div className="otp num">
            {digits.map((d, i) => (
              <input
                key={i}
                ref={(el) => {
                  inputs.current[i] = el;
                }}
                value={d}
                onChange={(e) => setDigit(i, e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Backspace" && !digits[i] && i > 0) inputs.current[i - 1]?.focus();
                }}
                inputMode="numeric"
                autoComplete={i === 0 ? "one-time-code" : "off"}
                maxLength={i === 0 ? 6 : 1}
                aria-label={`${t("auth.codeLabel")} ${i + 1}/6`}
                autoFocus={i === 0}
                disabled={busy}
              />
            ))}
          </div>
        </fieldset>
        {error ? (
          <p className="banner bg-err rounded" role="alert">
            <Icon name="alert" size={20} />
            {error}
          </p>
        ) : (
          <p className="t2" style={{ margin: 0 }}>
            {t("auth.codeAutofill")}
          </p>
        )}
        {resendIn > 0 ? (
          <p className="cap" style={{ margin: 0 }} aria-live="off">
            {t("auth.resendIn", { s: resendIn })}
          </p>
        ) : (
          <Button variant="text" onClick={() => void requestCode()} disabled={busy}>
            {t("auth.resend")}
          </Button>
        )}
      </div>
      <div className="foot">
        <Button type="submit" loading={busy} disabled={digits.some((d) => !d)}>
          {t("auth.verify")}
        </Button>
      </div>
    </form>
  );
}
