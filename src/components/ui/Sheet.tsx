"use client";

import { useEffect, useRef, type ReactNode } from "react";

/**
 * Bottom sheet / confirmation dialog on the native <dialog> element:
 * modal focus trap, Escape to close, focus returns to the opener, and the
 * page behind is inert. `busy` blocks closing while money is being posted.
 */
export function Sheet({
  open,
  onClose,
  labelledBy,
  role = "dialog",
  busy = false,
  children,
}: {
  open: boolean;
  onClose: () => void;
  labelledBy: string;
  role?: "dialog" | "alertdialog";
  busy?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const opener = useRef<Element | null>(null);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      opener.current = document.activeElement;
      d.showModal();
      // Start on the sheet itself, not on a control: a key still held from the
      // previous screen (Enter) can never toggle or confirm anything here.
      d.focus();
    } else if (!open && d.open) {
      d.close();
      (opener.current as HTMLElement | null)?.focus?.();
    }
  }, [open]);

  return (
    <dialog
      ref={ref}
      className="sheet"
      tabIndex={-1}
      role={role}
      aria-modal="true"
      aria-labelledby={labelledBy}
      aria-busy={busy || undefined}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
      onClick={(e) => {
        // Tap on the backdrop (outside the content box) closes the sheet.
        if (e.target === ref.current && !busy) onClose();
      }}
    >
      <div className="grab" aria-hidden="true" />
      {children}
    </dialog>
  );
}
