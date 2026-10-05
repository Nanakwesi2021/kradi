"use client";

import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent } from "react";
import { api } from "@/client/api";
import { Button } from "@/components/ui/Button";
import { TextField } from "@/components/ui/Fields";
import { Sheet } from "@/components/ui/Sheet";
import { useToast } from "@/components/ui/Toast";
import { useI18n } from "@/i18n/client";
import type { TKey } from "@/i18n/translate";

type Opt = { id: string; name: string };

/** Turns a refusal into one sentence the organization admin can act on. */
function useFail() {
  const { t } = useI18n();
  const toast = useToast();
  return (r: { code: string; message?: string; details?: Record<string, unknown> }) => {
    const reason = r.details?.reason;
    toast(reason === "plan_limit" ? t("org.planLimit") : reason === "billing_inactive" ? t("org.billingInactive") : (r.message ?? t(`errors.${r.code}` as TKey)), "error");
  };
}

function Select({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: { value: string; label: string }[] }) {
  const id = useId();
  return (
    <div>
      <label className="lbl" htmlFor={id}>
        {label}
      </label>
      <div className="field">
        <select id={id} value={value} onChange={(e) => onChange(e.target.value)} style={{ width: "100%", border: 0, background: "transparent", font: "inherit", color: "inherit" }}>
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}

export function AddShopForm({ orgId, shops, regions }: { orgId: string; shops: Opt[]; regions: Opt[] }) {
  const { t } = useI18n();
  const toast = useToast();
  const fail = useFail();
  const router = useRouter();
  const [name, setName] = useState("");
  const [area, setArea] = useState("");
  const [owner, setOwner] = useState("");
  const [regionId, setRegionId] = useState("");
  const [copy, setCopy] = useState(shops[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    const r = await api(`/api/org/${orgId}/shops`, { body: { name, ownerDisplayName: owner, ...(area ? { area } : {}), ...(regionId ? { regionId } : {}), ...(copy ? { copyRulesFrom: copy } : {}) } });
    setBusy(false);
    if (!r.ok) return fail(r);
    toast(t("org.shopCreated"));
    setName("");
    router.refresh();
  };
  return (
    <form onSubmit={submit} className="card pad stack-sm" aria-label={t("org.addShop")}>
      <h3 className="lbl" style={{ margin: 0 }}>
        {t("org.addShop")}
      </h3>
      <TextField label={t("org.shopName")} value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={60} />
      <TextField label={t("org.areaLabel")} value={area} onChange={(e) => setArea(e.target.value)} maxLength={80} />
      <TextField label={t("org.yourName")} value={owner} onChange={(e) => setOwner(e.target.value)} required maxLength={60} />
      {regions.length ? <Select label={t("org.region")} value={regionId} onChange={setRegionId} options={[{ value: "", label: t("org.noRegion") }, ...regions.map((r) => ({ value: r.id, label: r.name }))]} /> : null}
      <Select label={t("org.copyRules")} value={copy} onChange={setCopy} options={[{ value: "", label: t("org.none") }, ...shops.map((s) => ({ value: s.id, label: s.name }))]} />
      <Button type="submit" loading={busy} disabled={name.trim().length < 2 || !owner.trim()}>
        {t("org.create")}
      </Button>
    </form>
  );
}

export function AddRegionForm({ orgId }: { orgId: string }) {
  const { t } = useI18n();
  const fail = useFail();
  const toast = useToast();
  const router = useRouter();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        const r = await api(`/api/org/${orgId}/regions`, { body: { name } });
        setBusy(false);
        if (!r.ok) return fail(r);
        toast(t("org.done"));
        setName("");
        router.refresh();
      }}
      className="stack-sm"
      style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) auto", gap: 8, alignItems: "end" }}
    >
      <TextField label={t("org.regionName")} value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} />
      <Button type="submit" size="sm" loading={busy} disabled={!name.trim()} className="ask-btn">
        {t("org.addRegion")}
      </Button>
    </form>
  );
}

const ORG_ROLES = ["org_admin", "regional_manager", "org_finance"] as const;

export function InviteForm({ orgId, shops, regions, canInviteAdmin }: { orgId: string; shops: Opt[]; regions: Opt[]; canInviteAdmin: boolean }) {
  const { t } = useI18n();
  const fail = useFail();
  const [phone, setPhone] = useState("");
  const [name, setName] = useState("");
  const [role, setRole] = useState("staff");
  const [shopId, setShopId] = useState(shops[0]?.id ?? "");
  const [regionId, setRegionId] = useState(regions[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState<{ url: string; name: string } | null>(null);
  const roles = ["staff", "manager", ...ORG_ROLES.filter((r) => (r !== "org_admin" || canInviteAdmin) && (r !== "regional_manager" || regions.length > 0))];
  const isOrg = (ORG_ROLES as readonly string[]).includes(role);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    const body = isOrg ? { kind: "org_member", phone, name, role, ...(role === "regional_manager" ? { regionId } : {}) } : { kind: "shop_staff", phone, name, role, shopId };
    const r = await api<{ token: string }>(`/api/org/${orgId}/invitations`, { body });
    setBusy(false);
    if (!r.ok) return fail(r);
    setLink({ url: `${window.location.origin}/join/${r.data.token}`, name });
    setPhone("");
    setName("");
  };
  return (
    <form onSubmit={submit} className="card pad stack-sm" aria-label={t("org.invite")}>
      <h3 className="lbl" style={{ margin: 0 }}>
        {t("org.invite")}
      </h3>
      <TextField label={t("org.name")} value={name} onChange={(e) => setName(e.target.value)} required maxLength={60} />
      <TextField label={t("org.phone")} value={phone} onChange={(e) => setPhone(e.target.value)} required inputMode="tel" autoComplete="off" />
      <Select label={t("org.role")} value={role} onChange={setRole} options={roles.map((r) => ({ value: r, label: t(`org.role_${r}` as TKey) }))} />
      {!isOrg ? <Select label={t("org.shop")} value={shopId} onChange={setShopId} options={shops.map((s) => ({ value: s.id, label: s.name }))} /> : null}
      {role === "regional_manager" ? <Select label={t("org.region")} value={regionId} onChange={setRegionId} options={regions.map((r) => ({ value: r.id, label: r.name }))} /> : null}
      <Button type="submit" loading={busy} disabled={!phone.trim() || !name.trim()}>
        {t("org.sendInvite")}
      </Button>
      {link ? (
        <div className="banner bg-sync rounded stack-sm" role="status" style={{ alignItems: "stretch", flexDirection: "column" }}>
          <span>{t("org.inviteLink", { name: link.name })}</span>
          <input readOnly value={link.url} dir="ltr" onFocus={(e) => e.currentTarget.select()} aria-label={t("org.inviteLink", { name: link.name })} style={{ width: "100%", font: "inherit", padding: 8 }} />
        </div>
      ) : null}
    </form>
  );
}

/** Remove from a shop or from the organization, or move a staff member to another shop. */
export function StaffActions({ orgId, userId, staffId, name, shopId, shopName, orgName, shops, canTransfer }: { orgId: string; userId: string; staffId: string | null; name: string; shopId: string | null; shopName: string | null; orgName: string; shops: Opt[]; canTransfer: boolean }) {
  const { t } = useI18n();
  const fail = useFail();
  const toast = useToast();
  const router = useRouter();
  const titleId = useId();
  const [open, setOpen] = useState<null | "shop" | "organization">(null);
  const [busy, setBusy] = useState(false);
  const [to, setTo] = useState("");
  const others = shops.filter((s) => s.id !== shopId);
  const run = async (path: string, body: unknown) => {
    setBusy(true);
    const r = await api(path, { body });
    setBusy(false);
    if (!r.ok) return fail(r);
    toast(t("org.done"));
    setOpen(null);
    router.refresh();
  };
  return (
    <div style={{ display: "flex", gap: 6, flexWrap: "wrap", justifyContent: "flex-end" }}>
      {canTransfer && staffId && others.length ? (
        <>
          <label className="sr-only" htmlFor={`${titleId}-to`}>
            {t("org.transfer")}
          </label>
          <select id={`${titleId}-to`} value={to} onChange={(e) => setTo(e.target.value)} className="chip" style={{ font: "inherit" }}>
            <option value="">{t("org.transfer")}…</option>
            {others.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          {to ? (
            <Button size="sm" variant="ghost" className="ask-btn" loading={busy} onClick={() => void run(`/api/org/${orgId}/staff/${staffId}/transfer`, { toShopId: to })}>
              {t("org.transfer")}
            </Button>
          ) : null}
        </>
      ) : null}
      <Button size="sm" variant="ghost" className="ask-btn" onClick={() => setOpen(shopId ? "shop" : "organization")}>
        {t("org.remove")}
      </Button>
      {open ? (
        <Sheet open onClose={() => !busy && setOpen(null)} labelledBy={titleId} role="alertdialog" busy={busy}>
          <h2 className="h2" id={titleId}>
            {t("org.remove")}
          </h2>
          <p className="t2" style={{ margin: 0 }}>
            {t("org.removeConfirm", { name, scope: open === "shop" ? (shopName ?? "") : orgName })}
          </p>
          <div className="row2">
            <Button variant="danger" loading={busy} onClick={() => void run(`/api/org/${orgId}/members/${userId}/offboard`, open === "shop" ? { scope: "shop", shopId } : { scope: "organization" })}>
              {t("org.remove")}
            </Button>
            <Button variant="ghost" onClick={() => setOpen(null)} disabled={busy}>
              {t("common.cancel")}
            </Button>
          </div>
        </Sheet>
      ) : null}
    </div>
  );
}

export function AcceptInvitation({ token }: { token: string }) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  return (
    <div className="stack-sm">
      {error ? (
        <p className="banner bg-err rounded" role="alert">
          {t("org.joinInvalid")}
        </p>
      ) : null}
      <Button
        loading={busy}
        onClick={async () => {
          setBusy(true);
          const r = await api<{ kind: string }>("/api/invitations/accept", { body: { token } });
          setBusy(false);
          if (!r.ok) return setError(true);
          window.location.assign(r.data.kind === "shop_staff" ? "/m" : "/org");
        }}
      >
        {t("org.joinAccept")}
      </Button>
    </div>
  );
}

/** Places a shop in a region of the same organization (or none). */
export function RegionSelect({ orgId, shopId, shopName, regionId, regions }: { orgId: string; shopId: string; shopName: string; regionId: string | null; regions: Opt[] }) {
  const { t } = useI18n();
  const fail = useFail();
  const toast = useToast();
  const router = useRouter();
  const id = useId();
  const [value, setValue] = useState(regionId ?? "");
  return (
    <>
      <label className="sr-only" htmlFor={id}>
        {`${t("org.region")} · ${shopName}`}
      </label>
      <select
        id={id}
        className="chip"
        value={value}
        style={{ font: "inherit", maxWidth: 140 }}
        onChange={async (e) => {
          const next = e.target.value;
          const before = value;
          setValue(next);
          const r = await api(`/api/org/${orgId}/shops/${shopId}/region`, { method: "PATCH", body: { regionId: next || null } });
          if (!r.ok) {
            setValue(before);
            return fail(r);
          }
          toast(t("org.done"));
          router.refresh();
        }}
      >
        <option value="">{t("org.noRegion")}</option>
        {regions.map((r) => (
          <option key={r.id} value={r.id}>
            {r.name}
          </option>
        ))}
      </select>
    </>
  );
}
