"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { api } from "@/client/api";
import { Icon } from "@/components/ui/Icon";
import { useI18n } from "@/i18n/client";

interface BarcodeDetectorLike {
  detect(source: CanvasImageSource): Promise<{ rawValue: string }[]>;
}
declare global {
  interface Window {
    BarcodeDetector?: new (opts: { formats: string[] }) => BarcodeDetectorLike;
  }
}

const SCAN_INTERVAL_MS = 300;

/**
 * M28. Uses the browser's BarcodeDetector (Android Chrome) with the rear
 * camera. The QR holds an opaque token; the server resolves it only for the
 * shop that owns the account. Unsupported devices fall back to name search.
 */
export function QrScanner({ mode, amountMinor, note }: { mode: "credit" | "payment"; amountMinor: number; note: string }) {
  const { t } = useI18n();
  const router = useRouter();
  const video = useRef<HTMLVideoElement>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [resolving, setResolving] = useState(false);
  const back = mode === "credit" && amountMinor ? `/m/sale/customer?amount=${amountMinor}${note ? `&note=${encodeURIComponent(note)}` : ""}` : "/m/sale/customer?mode=payment";

  useEffect(() => {
    if (!window.BarcodeDetector || !navigator.mediaDevices?.getUserMedia) {
      setProblem(t("scan.unsupported")); // eslint-disable-line react-hooks/set-state-in-effect -- capability detection needs the browser
      return;
    }
    const detector = new window.BarcodeDetector({ formats: ["qr_code"] });
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setInterval> | null = null;
    let done = false;
    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: "environment" }, audio: false })
      .then(async (s) => {
        stream = s;
        if (!video.current) return;
        video.current.srcObject = s;
        await video.current.play();
        timer = setInterval(async () => {
          if (done || !video.current) return;
          const codes = await detector.detect(video.current).catch(() => []);
          const raw = codes[0]?.rawValue;
          if (!raw) return;
          done = true;
          setResolving(true);
          navigator.vibrate?.(60);
          const r = await api<{ id: string }>("/api/qr/resolve", { body: { token: raw } });
          if (r.ok) {
            router.replace(mode === "payment" ? `/m/customers/${r.data.id}/pay` : `/m/sale/customer?amount=${amountMinor}&account=${r.data.id}${note ? `&note=${encodeURIComponent(note)}` : ""}`);
            return;
          }
          setResolving(false);
          setProblem(r.code === "QR_EXPIRED" ? t("scan.expired") : r.code === "QR_INVALID" ? t("scan.invalid") : t(`errors.${r.code}`));
          setTimeout(() => {
            done = false;
          }, 2000);
        }, SCAN_INTERVAL_MS);
      })
      .catch(() => setProblem(t("scan.cameraDenied")));
    return () => {
      done = true;
      if (timer) clearInterval(timer);
      stream?.getTracks().forEach((tr) => tr.stop());
    };
  }, [amountMinor, mode, note, router, t]);

  return (
    <div className="scanner" style={{ position: "relative" }}>
      <video ref={video} muted playsInline aria-hidden="true" />
      <header className="top" style={{ position: "relative", zIndex: 1 }}>
        <Link className="ib" href={back} aria-label={t("common.close")} style={{ color: "#fff" }}>
          <Icon name="x" size={26} />
        </Link>
        <h1 style={{ color: "#fff" }}>{t("scan.title")}</h1>
      </header>
      <div className="center-col" style={{ position: "relative", zIndex: 1 }}>
        <div className="scan-frame" aria-hidden="true" />
        <p role="status" style={{ margin: 0, maxWidth: 300, color: "#fff" }}>
          {resolving ? t("common.loading") : problem ?? t("scan.help")}
        </p>
      </div>
      <div style={{ padding: "16px 16px 32px", position: "relative", zIndex: 1 }}>
        <Link className="btn" href={back} style={{ background: "rgba(255,255,255,.14)", color: "#fff" }}>
          <Icon name="search" size={20} />
          {t("scan.searchInstead")}
        </Link>
      </div>
    </div>
  );
}
