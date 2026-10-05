"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "@/client/api";
import { Button } from "@/components/ui/Button";
import { Switch, TextField } from "@/components/ui/Fields";
import { Icon } from "@/components/ui/Icon";
import { Sheet } from "@/components/ui/Sheet";
import { useToast } from "@/components/ui/Toast";
import { useI18n } from "@/i18n/client";

/**
 * Owner/manager: name, short practical note, and "block new credit".
 * Restricting never changes the balance and never blocks payments.
 */
export function CustomerEditButton({ accountId, name, notes, restricted }: { accountId: string; name: string; notes: string | null; restricted: boolean }) {
  const { t } = useI18n();
  const toast = useToast();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [draftName, setDraftName] = useState(name);
  const [draftNotes, setDraftNotes] = useState(notes ?? "");
  const [block, setBlock] = useState(restricted);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);

  const save = async () => {
    if (draftName.trim().length < 2) {
      setNameError(t("validation.name"));
      return;
    }
    setBusy(true);
    setError(null);
    setNameError(null);
    const r = await api(`/api/accounts/${accountId}`, {
      method: "PATCH",
      body: { name: draftName.trim(), notes: draftNotes.trim() || null, status: block ? "suspended" : "active" },
    });
    setBusy(false);
    if (!r.ok) {
      if (r.code === "VALIDATION" && r.fields?.name) setNameError(t("validation.name"));
      else setError(r.network ? t("errors.NETWORK") : t(`errors.${r.code}`));
      return;
    }
    setOpen(false);
    toast(t("customer.saved"));
    router.refresh();
  };

  return (
    <>
      <button type="button" className="ib" aria-label={t("customer.edit", { name })} onClick={() => setOpen(true)}>
        <Icon name="edit" size={20} />
      </button>
      {open ? (
        <Sheet open onClose={() => setOpen(false)} labelledBy="edit-title" busy={busy}>
          <h2 className="h2" id="edit-title">
            {t("customer.editTitle", { name })}
          </h2>
          <TextField label={t("customer.name")} value={draftName} onChange={(e) => setDraftName(e.target.value)} error={nameError} maxLength={60} />
          <TextField label={t("customer.notes")} value={draftNotes} onChange={(e) => setDraftNotes(e.target.value)} help={t("customer.notesHelp")} maxLength={200} multiline />
          <div className="card pad">
            <Switch checked={block} onChange={setBlock} label={t("customer.restrict")} help={t("customer.restrictHelp")} />
          </div>
          {error ? (
            <p className="banner bg-err rounded" role="alert">
              <Icon name="alert" size={20} />
              {error}
            </p>
          ) : null}
          <Button onClick={() => void save()} loading={busy}>
            {t("common.save")}
          </Button>
        </Sheet>
      ) : null}
    </>
  );
}
