"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "@/client/api";
import { Button } from "@/components/ui/Button";
import { ChipGroup, TextField } from "@/components/ui/Fields";
import { Icon } from "@/components/ui/Icon";
import { Sheet } from "@/components/ui/Sheet";
import { useToast } from "@/components/ui/Toast";
import { useI18n } from "@/i18n/client";
import { normalizeMoroccanMobile } from "@/lib/phone";

function Add() {
  const { t } = useI18n();
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [role, setRole] = useState<"staff" | "manager">("staff");
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<{ name?: string; phone?: string; form?: string }>({});
  const submit = async () => {
    const e164 = normalizeMoroccanMobile(phone);
    const e = { name: name.trim().length < 2 ? t("validation.name") : undefined, phone: e164 ? undefined : t("validation.phone") };
    setErrors(e);
    if (e.name || e.phone) return;
    setBusy(true);
    const r = await api("/api/staff", { body: { name: name.trim(), phone: e164, role } });
    setBusy(false);
    if (!r.ok) {
      setErrors({ form: t(`errors.${r.code}`) });
      return;
    }
    setOpen(false);
    setName("");
    setPhone("");
    toast(t("team.added"));
    router.refresh();
  };
  return (
    <>
      <div className="foot">
        <Button onClick={() => setOpen(true)}>
          <Icon name="userplus" />
          {t("team.add")}
        </Button>
      </div>
      {open ? (
        <Sheet open onClose={() => setOpen(false)} labelledBy="add-staff" busy={busy}>
          <h2 className="h2" id="add-staff">
            {t("team.add")}
          </h2>
          <TextField label={t("team.addName")} value={name} onChange={(e) => setName(e.target.value)} error={errors.name} autoFocus />
          <TextField label={t("customer.phone")} prefix="+212" type="tel" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} error={errors.phone} className="num" />
          <ChipGroup
            label={t("more.title")}
            hideLabel
            value={role}
            onChange={setRole}
            options={[
              { value: "staff", label: t("more.staff") },
              { value: "manager", label: t("more.manager") },
            ]}
          />
          {errors.form ? (
            <p className="banner bg-err rounded" role="alert">
              <Icon name="alert" size={20} />
              {errors.form}
            </p>
          ) : null}
          <Button onClick={() => void submit()} loading={busy}>
            {t("team.add")}
          </Button>
        </Sheet>
      ) : null}
    </>
  );
}

function Remove({ staffId, name }: { staffId: string; name: string }) {
  const { t } = useI18n();
  const router = useRouter();
  const toast = useToast();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <>
      <button type="button" className="ib" aria-label={`${t("team.remove")} ${name}`} onClick={() => setConfirm(true)}>
        <Icon name="x" size={20} />
      </button>
      {confirm ? (
        <Sheet open onClose={() => setConfirm(false)} labelledBy={`rm-${staffId}`} role="alertdialog" busy={busy}>
          <h2 className="h2" id={`rm-${staffId}`}>
            {t("team.remove")} {name} ?
          </h2>
          <p className="t2" style={{ margin: 0 }}>
            {t("team.removeBody")}
          </p>
          <Button
            variant="danger"
            loading={busy}
            onClick={async () => {
              setBusy(true);
              const r = await api(`/api/staff/${staffId}`, { method: "DELETE" });
              setBusy(false);
              if (!r.ok) toast(t(`errors.${r.code}`), "error");
              setConfirm(false);
              router.refresh();
            }}
          >
            {t("team.remove")}
          </Button>
          <Button variant="ghost" onClick={() => setConfirm(false)} disabled={busy}>
            {t("common.cancel")}
          </Button>
        </Sheet>
      ) : null}
    </>
  );
}

export const TeamActions = { Add, Remove };
