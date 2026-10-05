"use client";

import { useEffect } from "react";
import { APP_VERSION } from "@/lib/sync-protocol";

/**
 * Registers /sw.js (production builds; in development only with
 * localStorage.kredi_sw = "1", so hot reload is not served from cache) and
 * asks it to refresh the offline fallback page for the current language.
 */
export function ServiceWorkerRegistration() {
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    let enabled = process.env.NODE_ENV === "production";
    try {
      enabled ||= localStorage.getItem("kredi_sw") === "1";
    } catch {
      // storage blocked: keep the default
    }
    if (!enabled) return;
    void navigator.serviceWorker
      .register(`/sw.js?v=${APP_VERSION}`, { scope: "/" })
      .then(() => navigator.serviceWorker.ready)
      .then((reg) => reg.active?.postMessage({ type: "refresh-shell" }))
      .catch(() => undefined);
  }, []);
  return null;
}
