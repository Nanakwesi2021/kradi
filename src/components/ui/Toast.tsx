"use client";

import { createContext, useCallback, useContext, useState, type ReactNode } from "react";
import { Icon } from "./Icon";

interface ToastItem {
  id: number;
  message: string;
  tone: "info" | "error";
}

const Ctx = createContext<(message: string, tone?: "info" | "error") => void>(() => {});
const DURATION_MS = 4000;
let seq = 0;

/** Polite status toasts; error toasts are assertive and stay until dismissed. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const dismiss = (id: number) => setItems((xs) => xs.filter((x) => x.id !== id));
  const show = useCallback((message: string, tone: "info" | "error" = "info") => {
    const id = ++seq;
    setItems((xs) => [...xs.slice(-2), { id, message, tone }]);
    if (tone === "info") setTimeout(() => setItems((xs) => xs.filter((x) => x.id !== id)), DURATION_MS);
  }, []);
  return (
    <Ctx.Provider value={show}>
      {children}
      <div className="toast-region" role="status" aria-live="polite">
        {items
          .filter((i) => i.tone === "info")
          .map((i) => (
            <div key={i.id} className="toast">
              <Icon name="check" size={20} stroke={2.6} />
              <span className="grow">{i.message}</span>
            </div>
          ))}
      </div>
      <div className="toast-region" role="alert" aria-live="assertive" style={{ bottom: "auto", top: 16 }}>
        {items
          .filter((i) => i.tone === "error")
          .map((i) => (
            <div key={i.id} className="toast error">
              <Icon name="alert" size={20} />
              <span className="grow">{i.message}</span>
              <button className="ib" style={{ color: "#fff", width: 40, height: 40 }} onClick={() => dismiss(i.id)} aria-label="×">
                <Icon name="x" size={18} />
              </button>
            </div>
          ))}
      </div>
    </Ctx.Provider>
  );
}

export const useToast = () => useContext(Ctx);
