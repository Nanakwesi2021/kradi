"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { useI18n } from "@/i18n/client";

interface Detector {
  detect(source: CanvasImageSource): Promise<{ rawValue: string }[]>;
}
type DetectorCtor = new (opts: { formats: string[] }) => Detector;

const FORMATS = ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39", "qr_code"];

/**
 * Product barcode scanning where the browser supports it (BarcodeDetector,
 * rear camera). Never required: the POS always offers search and typing the
 * code (§24). Calls onCode once per detection, then stops.
 */
export function BarcodeScanner({ onCode, onClose }: { onCode: (code: string) => void; onClose: () => void }) {
  const { t } = useI18n();
  const video = useRef<HTMLVideoElement>(null);
  const [unsupported, setUnsupported] = useState(false);

  useEffect(() => {
    const Ctor = (window as unknown as { BarcodeDetector?: DetectorCtor }).BarcodeDetector;
    if (!Ctor || !navigator.mediaDevices?.getUserMedia) {
      setUnsupported(true); // eslint-disable-line react-hooks/set-state-in-effect -- capability detection needs the browser
      return;
    }
    const detector = new Ctor({ formats: FORMATS });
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
          const raw = codes[0]?.rawValue?.trim();
          if (!raw) return;
          done = true;
          navigator.vibrate?.(60);
          onCode(raw);
        }, 300);
      })
      .catch(() => setUnsupported(true));
    return () => {
      done = true;
      if (timer) clearInterval(timer);
      stream?.getTracks().forEach((tr) => tr.stop());
    };
  }, [onCode]);

  return (
    <div className="card pad stack-sm">
      {unsupported ? <p className="t2" style={{ margin: 0 }}>{t("com.scanUnsupported")}</p> : <video ref={video} muted playsInline aria-label={t("com.scanCamera")} style={{ width: "100%", borderRadius: 12, background: "#000", maxHeight: 260 }} />}
      <Button variant="ghost" onClick={onClose}>
        {t("common.close")}
      </Button>
    </div>
  );
}
